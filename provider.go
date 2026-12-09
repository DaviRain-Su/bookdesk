package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/egoist/mygo"
)

// ChatRequest 是一次聊天补全。System 单独放，不写进会话记忆。
type ChatRequest struct {
	BaseURL   string
	APIKey    string
	Model     string
	System    string
	Messages  []anthropicMessage
	MaxTokens int64
	Effort    string
}

// Provider 是内置的 HTTP 聊天通道。外部 Agent 不走这里。
// Stream 自己把增量经 acp:update 推给前端，并响应 turnID 的停止信号。
type Provider interface {
	Stream(ctx context.Context, win *mygo.Window, turnID string, req ChatRequest) ChatReply
}

type anthropicProvider struct{}

func (anthropicProvider) Stream(ctx context.Context, win *mygo.Window, turnID string, req ChatRequest) ChatReply {
	effort := req.Effort
	if effort == "" {
		effort = "low"
	}
	return postMessagesStream(ctx, win, turnID, req.BaseURL, req.APIKey, req.Model, req.System, effort, req.Messages, req.MaxTokens)
}

type openaiCompatProvider struct{}

type openAIChatRequest struct {
	Model     string             `json:"model"`
	Stream    bool               `json:"stream"`
	Messages  []anthropicMessage `json:"messages"`
	MaxTokens int64              `json:"max_tokens,omitempty"`
}

type openAIErrorBody struct {
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

type openAIStreamChunk struct {
	Choices []struct {
		Delta struct {
			Content string `json:"content"`
		} `json:"delta"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func chatCompletionsURL(base string) string {
	return strings.TrimRight(strings.TrimSpace(base), "/") + "/chat/completions"
}

func openAIHTTPError(resp *http.Response, raw []byte) ChatReply {
	var payload openAIErrorBody
	if err := json.Unmarshal(raw, &payload); err == nil && payload.Error != nil && payload.Error.Message != "" {
		return ChatReply{OK: false, Message: payload.Error.Message}
	}
	return ChatReply{OK: false, Message: fmt.Sprintf("模型服务返回错误（HTTP %d）。", resp.StatusCode)}
}

// Stream 调 OpenAI 兼容的 /chat/completions。Key 为空时不送 Authorization，
// 这样本机 Ollama（11434）和 LM Studio（1234）不用钥匙串也能用。
func (openaiCompatProvider) Stream(ctx context.Context, win *mygo.Window, turnID string, req ChatRequest) ChatReply {
	messages := make([]anthropicMessage, 0, len(req.Messages)+1)
	if strings.TrimSpace(req.System) != "" {
		messages = append(messages, anthropicMessage{Role: "system", Content: req.System})
	}
	messages = append(messages, req.Messages...)
	body, err := json.Marshal(openAIChatRequest{
		Model:     req.Model,
		Stream:    true,
		Messages:  messages,
		MaxTokens: req.MaxTokens,
	})
	if err != nil {
		return ChatReply{OK: false, Message: "准备请求失败。"}
	}

	reqCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := builtinRegister(turnID)
	go func() {
		select {
		case <-stop:
			cancel()
		case <-reqCtx.Done():
		}
	}()
	defer builtinUnregister(turnID)

	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodPost, chatCompletionsURL(req.BaseURL), bytes.NewReader(body))
	if err != nil {
		return ChatReply{OK: false, Message: "连不上模型服务，请检查网络或设置里的 API 地址。"}
	}
	httpReq.Header.Set("content-type", "application/json")
	if key := strings.TrimSpace(req.APIKey); key != "" {
		httpReq.Header.Set("authorization", "Bearer "+key)
	}

	resp, err := anthropicClient.Do(httpReq)
	if err != nil {
		if reqCtx.Err() != nil {
			return stoppedReply("")
		}
		return ChatReply{OK: false, Message: "连不上模型服务，请检查网络或设置里的 API 地址。"}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 16*1024*1024))
		return openAIHTTPError(resp, raw)
	}

	var text strings.Builder
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(line[len("data:"):])
		if payload == "" || payload == "[DONE]" {
			continue
		}
		var chunk openAIStreamChunk
		if err := json.Unmarshal([]byte(payload), &chunk); err != nil {
			continue
		}
		if chunk.Error != nil && chunk.Error.Message != "" {
			return ChatReply{OK: false, Message: chunk.Error.Message}
		}
		if len(chunk.Choices) == 0 || chunk.Choices[0].Delta.Content == "" {
			continue
		}
		delta := chunk.Choices[0].Delta.Content
		text.WriteString(delta)
		emitAcpUpdate(win, turnID, "text", delta)
	}
	if err := scanner.Err(); err != nil {
		if reqCtx.Err() != nil {
			return stoppedReply(text.String())
		}
		if partial := strings.TrimSpace(text.String()); partial != "" {
			return ChatReply{OK: true, Text: partial}
		}
		return ChatReply{OK: false, Message: "模型服务返回了无法解析的内容。"}
	}

	answer := strings.TrimSpace(text.String())
	if answer == "" {
		return ChatReply{OK: false, Message: "模型没有返回文字，请再试一次。"}
	}
	return ChatReply{OK: true, Text: answer}
}

// streamHTTP 把非 Agent 的对话交给当前引擎：openai 走兼容通道，其余走 Anthropic。
func streamHTTP(ctx context.Context, sessionKey, turnID, system, user, effort string, maxTokens int64, remember bool) ChatReply {
	engine := readSetting(settingEngine, defaultEngine)
	var provider Provider
	req := ChatRequest{
		System:    system,
		MaxTokens: maxTokens,
		Effort:    effort,
	}
	if engine == engineOpenAI {
		req.Model = readSetting(settingOpenAIModel, "")
		req.BaseURL = readSetting(settingOpenAIBase, "")
		if strings.TrimSpace(req.Model) == "" {
			return ChatReply{OK: false, Message: "还没有填写模型名。打开设置，在 OpenAI 兼容里填本地模型的名字。"}
		}
		if strings.TrimSpace(req.BaseURL) == "" {
			return ChatReply{OK: false, Message: "还没有填写 API 地址。本地 Ollama 一般是 http://127.0.0.1:11434/v1。"}
		}
		if key := openAICompatKeyReader(); key != nil {
			req.APIKey = *key
		}
		provider = openaiCompatProvider{}
	} else {
		key := readKey()
		if key == nil {
			return missingKeyReply()
		}
		req.APIKey = *key
		req.Model = readSetting(settingModel, defaultModel)
		req.BaseURL = readSetting(settingBaseURL, defaultBaseURL)
		provider = anthropicProvider{}
	}

	messages := []anthropicMessage{{Role: "user", Content: user}}
	if sessionKey != "" {
		messages = append(builtinSession(sessionKey), messages...)
	}
	req.Messages = messages
	reply := provider.Stream(ctx, mygo.CallerWindow(ctx), turnID, req)
	if reply.OK && remember && sessionKey != "" {
		builtinRemember(sessionKey, user, reply.Text)
	}
	return reply
}
