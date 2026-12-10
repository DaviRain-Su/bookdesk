package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"runtime"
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
	if _, err := openAIAuthorization("http://8.8.8.8/v1", "sk-public"); err == nil {
		t.Fatal("a keyed plaintext request to 8.8.8.8 was allowed")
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
	if strings.Contains(reply.Message, "无法解析") || !strings.Contains(reply.Message, "超时") {
		t.Fatalf("headers then silence should be a timeout: %+v", reply)
	}
}

func TestOpenAICompatCallerCancelIsNotTimeout(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		timer := time.NewTimer(2 * time.Second)
		defer timer.Stop()
		select {
		case <-r.Context().Done():
		case <-timer.C:
		}
	}))
	defer srv.Close()
	go func() {
		time.Sleep(40 * time.Millisecond)
		cancel()
	}()
	reply := (openaiCompatProvider{}).Stream(ctx, nil, "turn-oai-cancel", ChatRequest{
		BaseURL: srv.URL + "/v1", Model: "local",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if reply.OK || !strings.Contains(reply.Message, "已取消") || strings.Contains(reply.Message, "超时") {
		t.Fatalf("caller cancel was reported as a timeout: %+v", reply)
	}
}

func TestOpenAICompatUsesHTTPProxy(t *testing.T) {
	if os.Getenv("BOOKDESK_PROXY_CHILD") == "1" {
		reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-proxy", ChatRequest{
			BaseURL: "http://upstream.test/v1", Model: "local",
			Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
		})
		if !reply.OK || reply.Text != "ok" {
			t.Fatalf("proxy request failed: %+v", reply)
		}
		return
	}
	var hits int
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer proxy.Close()
	// 进程里第一次拨号会把代理环境缓存住。子进程在第一次请求前就带上 HTTP_PROXY，
	// 和用户启动应用时环境里已经有代理一样。
	cmd := exec.Command(os.Args[0], "-test.run=^TestOpenAICompatUsesHTTPProxy$", "-test.count=1")
	cmd.Env = proxyTestEnv(proxy.URL)
	out, err := cmd.CombinedOutput()
	if err != nil || hits != 1 {
		t.Fatalf("proxy hits=%d err=%v\n%s", hits, err, out)
	}
}

func proxyTestEnv(proxyURL string) []string {
	var env []string
	for _, kv := range os.Environ() {
		key, _, _ := strings.Cut(kv, "=")
		switch strings.ToUpper(key) {
		case "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY":
			continue
		default:
			env = append(env, kv)
		}
	}
	return append(env,
		"BOOKDESK_PROXY_CHILD=1",
		"HTTP_PROXY="+proxyURL,
		"http_proxy="+proxyURL,
		"HTTPS_PROXY="+proxyURL,
		"https_proxy="+proxyURL,
		"NO_PROXY=",
		"no_proxy=",
	)
}

func TestOpenAICompatReusesConnections(t *testing.T) {
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"x\"}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer local.Close()
	beforeG := runtime.NumGoroutine()
	beforeFD := countFDs(t)
	for i := 0; i < 40; i++ {
		got := (openaiCompatProvider{}).Stream(context.Background(), nil, fmt.Sprintf("turn-oai-reuse-%d", i), ChatRequest{
			BaseURL: local.URL + "/v1", Model: "local",
			Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
		})
		if !got.OK {
			t.Fatalf("request %d: %+v", i, got)
		}
	}
	time.Sleep(30 * time.Millisecond)
	runtime.GC()
	if grown := runtime.NumGoroutine() - beforeG; grown > 12 {
		t.Fatalf("goroutines grew by %d", grown)
	}
	if grown := countFDs(t) - beforeFD; grown > 16 {
		t.Fatalf("file descriptors grew by %d", grown)
	}
}

func TestOpenAICompatTruncatedContentIsNotComplete(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"半截\"},\"finish_reason\":\"length\"}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()
	reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-cut-text", ChatRequest{
		BaseURL: srv.URL + "/v1", Model: "local",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if reply.OK || !strings.Contains(reply.Text, "半截") || !strings.Contains(reply.Message, "截断") {
		t.Fatalf("truncated content was treated as a complete answer: %+v", reply)
	}
}

func TestWatchdogJoinedBeforeStreamReturns(t *testing.T) {
	entered := make(chan struct{})
	release := make(chan struct{})
	released := false
	prev := openAIWatchdogStart
	openAIWatchdogStart = func() {
		close(entered)
		<-release
	}
	defer func() {
		openAIWatchdogStart = prev
		if !released {
			close(release)
		}
	}()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()
	done := make(chan ChatReply, 1)
	go func() {
		done <- (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-join", ChatRequest{
			BaseURL: srv.URL + "/v1", Model: "local",
			Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
		})
	}()
	<-entered
	select {
	case reply := <-done:
		t.Fatalf("Stream returned before the watchdog exited: %+v", reply)
	case <-time.After(80 * time.Millisecond):
	}
	released = true
	close(release)
	reply := <-done
	if !reply.OK || reply.Text != "ok" {
		t.Fatalf("joined request failed: %+v", reply)
	}
}

func TestWatchdogResetKeepsTheLocalTimeout(t *testing.T) {
	prev := openAIIdleTimeout
	openAIIdleTimeout = time.Hour
	defer func() { openAIIdleTimeout = prev }()
	started := make(chan struct{})
	prevHook := openAIWatchdogStart
	openAIWatchdogStart = func() { close(started) }
	defer func() { openAIWatchdogStart = prevHook }()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-started
		openAIIdleTimeout = 20 * time.Millisecond
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"还在\"}}]}\n\n")
		w.(http.Flusher).Flush()
		time.Sleep(200 * time.Millisecond)
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()
	reply := (openaiCompatProvider{}).Stream(context.Background(), nil, "turn-oai-local-idle", ChatRequest{
		BaseURL: srv.URL + "/v1", Model: "local",
		Messages: []anthropicMessage{{Role: "user", Content: "hi"}},
	})
	if !reply.OK || reply.Text != "还在" {
		t.Fatalf("watchdog reset read the global timeout: %+v", reply)
	}
}

func countFDs(t *testing.T) int {
	t.Helper()
	// Linux 用 /proc/self/fd，macOS 没有 procfs，用 /dev/fd 同样按文件数。
	dir := "/proc/self/fd"
	if _, err := os.ReadDir(dir); err != nil {
		dir = "/dev/fd"
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	return len(entries)
}
