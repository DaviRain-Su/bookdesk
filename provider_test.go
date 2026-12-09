package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestOpenAICompatParsesSSEWithoutKey(t *testing.T) {
	var auth string
	var got openAIChatRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("authorization")
		if r.URL.Path != "/v1/chat/completions" {
			t.Errorf("path = %s", r.URL.Path)
		}
		raw, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(raw, &got); err != nil {
			t.Errorf("body: %v", err)
		}
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"你\"}}]}\n\n")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"好\"}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()

	reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai", ChatRequest{
		BaseURL:   srv.URL + "/v1",
		Model:     "llama3.2",
		System:    "sys",
		Messages:  []anthropicMessage{{Role: "user", Content: "hi"}},
		MaxTokens: 100,
	})
	if !reply.OK || reply.Text != "你好" {
		t.Fatalf("stream reply wrong: %+v", reply)
	}
	if auth != "" {
		t.Fatalf("empty key should omit Authorization, got %q", auth)
	}
	if !got.Stream || got.Model != "llama3.2" || got.MaxTokens != 100 {
		t.Fatalf("request fields: %+v", got)
	}
	if len(got.Messages) != 2 || got.Messages[0].Role != "system" || got.Messages[1].Role != "user" {
		t.Fatalf("messages: %+v", got.Messages)
	}
}

func TestOpenAICompatSendsBearerAndReportsHTTPError(t *testing.T) {
	var auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("authorization")
		w.WriteHeader(http.StatusUnauthorized)
		fmt.Fprint(w, `{"error":{"message":"bad key","type":"invalid_request_error"}}`)
	}))
	defer srv.Close()

	reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-401", ChatRequest{
		BaseURL:  srv.URL + "/v1",
		APIKey:   "sk-test",
		Model:    "local",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if auth != "Bearer sk-test" {
		t.Fatalf("authorization = %q", auth)
	}
	if reply.OK || !strings.Contains(reply.Message, "bad key") {
		t.Fatalf("HTTP error should surface its message: %+v", reply)
	}
}

func TestOpenAICompatStreamError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"error\":{\"message\":\"overloaded\"}}\n\n")
	}))
	defer srv.Close()

	reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-err", ChatRequest{
		BaseURL:  srv.URL + "/v1",
		Model:    "local",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if reply.OK || !strings.Contains(reply.Message, "overloaded") {
		t.Fatalf("stream error should surface its message: %+v", reply)
	}
}

func TestOpenAICompatStopKeepsPartialText(t *testing.T) {
	first := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"开头\"}}]}\n\n")
		w.(http.Flusher).Flush()
		close(first)
		<-r.Context().Done()
	}))
	defer srv.Close()

	type done struct{ reply ChatReply }
	ch := make(chan done, 1)
	go func() {
		ch <- done{(openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-stop", ChatRequest{
			BaseURL:  srv.URL + "/v1",
			Model:    "local",
			Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
		})}
	}()
	<-first
	builtinCancel("turn-oai-stop")
	reply := (<-ch).reply
	if reply.OK {
		if !strings.Contains(reply.Text, "（已停止）") {
			t.Fatalf("partial text should be marked as stopped: %+v", reply)
		}
	} else if reply.Message != "已停止。" {
		t.Fatalf("cancelled turn should report stopped: %+v", reply)
	}
}

func TestOpenAICompatDisconnectIsIncomplete(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"答到一半\"}}]}\n\n")
	}))
	defer srv.Close()
	reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-drop", ChatRequest{
		BaseURL: srv.URL + "/v1", Model: "local",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if reply.OK || !strings.Contains(reply.Text, "答到一半") || !strings.Contains(reply.Message, "不完整") {
		t.Fatalf("dropped stream should keep the partial and not count as success: %+v", reply)
	}
}

func TestOpenAICompatIgnoresDataAfterDone(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"丁\"}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"AFTERDONE\"}}]}\n\n")
	}))
	defer srv.Close()
	reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-done", ChatRequest{
		BaseURL: srv.URL + "/v1", Model: "local",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if !reply.OK || reply.Text != "丁" || strings.Contains(reply.Text, "AFTERDONE") {
		t.Fatalf("data after DONE was kept: %+v", reply)
	}
}

func TestOpenAICompatStringErrorAndReasoning(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		fmt.Fprint(w, `{"error":"model not found"}`)
	}))
	defer srv.Close()
	reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-str", ChatRequest{
		BaseURL: srv.URL + "/v1", Model: "missing",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if reply.OK || !strings.Contains(reply.Message, "model not found") {
		t.Fatalf("string error was not parsed: %+v", reply)
	}

	reason := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"想过了\"}}]}\n\n")
		fmt.Fprint(w, "data: {\"choices\":[{\"finish_reason\":\"stop\"}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer reason.Close()
	reasoned := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-reason", ChatRequest{
		BaseURL: reason.URL + "/v1", Model: "r1",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if !reasoned.OK || reasoned.Text != "想过了" {
		t.Fatalf("reasoning-only output was dropped: %+v", reasoned)
	}
}

func TestOpenAICompatRefusesRemoteHTTPKey(t *testing.T) {
	reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-http", ChatRequest{
		BaseURL: "http://example.com/v1", APIKey: "sk-test", Model: "m",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if reply.OK || !strings.Contains(reply.Message, "http") {
		t.Fatalf("remote http key should be refused: %+v", reply)
	}
	local, err := openAIAuthorization("http://127.0.0.1:11434/v1", "sk-local")
	if err != nil || local != "sk-local" {
		t.Fatalf("localhost http key should be allowed: %q %v", local, err)
	}
	for _, base := range []string{"http://localhost.:11434/v1", "http://127.0.0.2:1234/v1"} {
		got, err := openAIAuthorization(base, "sk-loop")
		if err != nil || got != "sk-loop" {
			t.Fatalf("%s should be loopback: %q %v", base, got, err)
		}
	}
}

func TestOpenAICompatIdleBeforeHeadersIsTimeout(t *testing.T) {
	prev := openAIIdleTimeout
	openAIIdleTimeout = 200 * time.Millisecond
	defer func() { openAIIdleTimeout = prev }()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		timer := time.NewTimer(2 * time.Second)
		defer timer.Stop()
		select {
		case <-r.Context().Done():
		case <-timer.C:
		}
	}))
	defer srv.Close()
	reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-idle-head", ChatRequest{
		BaseURL: srv.URL + "/v1", Model: "local",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if reply.OK || strings.Contains(reply.Message, "已停止") || !strings.Contains(reply.Message, "超时") {
		t.Fatalf("idle before headers should say timeout: %+v", reply)
	}
}

func TestOpenAICompatTruncatedReasoningIsNotAnAnswer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"还在想\"},\"finish_reason\":\"length\"}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()
	reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-cut", ChatRequest{
		BaseURL: srv.URL + "/v1", Model: "r1",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if reply.OK || strings.Contains(reply.Text, "还在想") {
		t.Fatalf("truncated reasoning was treated as the answer: %+v", reply)
	}
}

func TestOpenAICompatIdleTimeoutDoesNotSucceed(t *testing.T) {
	prev := openAIIdleTimeout
	openAIIdleTimeout = 200 * time.Millisecond
	defer func() { openAIIdleTimeout = prev }()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"开始\"}}]}\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer srv.Close()
	reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-idle", ChatRequest{
		BaseURL: srv.URL + "/v1", Model: "local",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if reply.OK || !strings.Contains(reply.Text, "开始") {
		t.Fatalf("idle timeout should not store a successful partial: %+v", reply)
	}
}
