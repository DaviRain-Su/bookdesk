package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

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

type openAIStreamChunk struct {
	Choices []struct {
		Delta struct {
			Content          string `json:"content"`
			ReasoningContent string `json:"reasoning_content"`
			Reasoning        string `json:"reasoning"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Error json.RawMessage `json:"error"`
}

// 本地慢模型可以很久才吐完，但不能一直没有任何字节。空闲超时，而不是整段请求 5 分钟。
// 测试可以改这个值；Stream 开头会抄进局部变量，看门狗重置时不再读它。
var openAIIdleTimeout = 5 * time.Minute

// openAIWatchdogStart 只给测试用。看门狗一启动就调用，Stream 会等到它返回。
var openAIWatchdogStart func()

// 从默认 Transport 克隆，才能沿用 HTTP(S)_PROXY，并复用连接。
func newOpenAITransport() *http.Transport {
	if base, ok := http.DefaultTransport.(*http.Transport); ok {
		return base.Clone()
	}
	return &http.Transport{Proxy: http.ProxyFromEnvironment, IdleConnTimeout: 90 * time.Second}
}

var (
	openAITransport  = newOpenAITransport()
	openAIHTTPClient = &http.Client{Transport: openAITransport}
)

func chatCompletionsURL(base string) string {
	return strings.TrimRight(strings.TrimSpace(base), "/") + "/chat/completions"
}

func openAIErrorText(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	if raw[0] == '"' {
		var message string
		if err := json.Unmarshal(raw, &message); err == nil {
			return strings.TrimSpace(message)
		}
	}
	var payload struct {
		Message string `json:"message"`
	}
	if err := json.Unmarshal(raw, &payload); err == nil {
		return strings.TrimSpace(payload.Message)
	}
	return ""
}

func openAIHTTPError(resp *http.Response, raw []byte) ChatReply {
	var payload struct {
		Error json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal(raw, &payload); err == nil {
		if message := openAIErrorText(payload.Error); message != "" {
			return ChatReply{OK: false, Message: message}
		}
	}
	return ChatReply{OK: false, Message: fmt.Sprintf("模型服务返回错误（HTTP %d）。", resp.StatusCode)}
}

func localHTTPHost(host string) bool {
	host = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	switch host {
	case "localhost", "127.0.0.1", "::1":
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// openAIAuthorization 空 Key 不发送。明文 http 只允许本机，避免把 Key 发到网上。
func openAIAuthorization(baseURL, key string) (string, error) {
	key = strings.TrimSpace(key)
	if key == "" {
		return "", nil
	}
	parsed, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || parsed.Hostname() == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", fmt.Errorf("API 地址不正确。请填写 http:// 或 https:// 开头的 /v1 根地址。")
	}
	if parsed.Scheme == "http" && !localHTTPHost(parsed.Hostname()) {
		return "", fmt.Errorf("不会把 API Key 发到非本机的 http 地址。请改用 https，或去掉 Key。")
	}
	return key, nil
}

func incompleteReply(partial string) ChatReply {
	partial = strings.TrimSpace(partial)
	const message = "连接中断，回答可能不完整。"
	if partial == "" {
		return ChatReply{OK: false, Message: "模型服务返回了无法解析的内容。"}
	}
	return ChatReply{OK: false, Text: partial, Message: message}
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

	authKey, authErr := openAIAuthorization(req.BaseURL, req.APIKey)
	if authErr != nil {
		return ChatReply{OK: false, Message: authErr.Error()}
	}

	reqCtx, cancel := context.WithCancel(ctx)
	var userStopped atomic.Bool
	var idleFired atomic.Bool
	stop := builtinRegister(turnID)
	activity := make(chan struct{}, 1)
	idle := openAIIdleTimeout
	var watchdog sync.WaitGroup
	watchdog.Add(1)
	go func() {
		defer watchdog.Done()
		if openAIWatchdogStart != nil {
			openAIWatchdogStart()
		}
		timer := time.NewTimer(idle)
		defer timer.Stop()
		for {
			select {
			case <-reqCtx.Done():
				return
			case <-stop:
				userStopped.Store(true)
				cancel()
				return
			case <-activity:
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timer.Reset(idle)
			case <-timer.C:
				idleFired.Store(true)
				cancel()
				return
			}
		}
	}()
	defer func() {
		cancel()
		watchdog.Wait()
		builtinUnregister(turnID)
	}()

	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodPost, chatCompletionsURL(req.BaseURL), bytes.NewReader(body))
	if err != nil {
		return ChatReply{OK: false, Message: "连不上模型服务，请检查网络或设置里的 API 地址。"}
	}
	httpReq.Header.Set("content-type", "application/json")
	if authKey != "" {
		httpReq.Header.Set("authorization", "Bearer "+authKey)
	}

	resp, err := openAIHTTPClient.Do(httpReq)
	if err != nil {
		return classifyOpenAIFailure(ctx, userStopped.Load(), idleFired.Load(), "")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 16*1024*1024))
		return openAIHTTPError(resp, raw)
	}

	var text strings.Builder
	var reasoning strings.Builder
	sawDone := false
	finishReason := ""
	noteActivity := func() {
		select {
		case activity <- struct{}{}:
		default:
		}
	}
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		noteActivity()
		line := scanner.Text()
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(line[len("data:"):])
		if payload == "" {
			continue
		}
		if payload == "[DONE]" {
			sawDone = true
			break
		}
		var chunk openAIStreamChunk
		if err := json.Unmarshal([]byte(payload), &chunk); err != nil {
			continue
		}
		if message := openAIErrorText(chunk.Error); message != "" {
			partial := strings.TrimSpace(text.String())
			if partial == "" {
				return ChatReply{OK: false, Message: message}
			}
			return ChatReply{OK: false, Text: partial, Message: message}
		}
		if len(chunk.Choices) == 0 {
			continue
		}
		choice := chunk.Choices[0]
		if choice.FinishReason != "" {
			finishReason = choice.FinishReason
		}
		delta := choice.Delta.Content
		if delta == "" {
			delta = choice.Delta.ReasoningContent
		}
		if delta == "" {
			delta = choice.Delta.Reasoning
		}
		if choice.Delta.Content == "" && delta != "" {
			reasoning.WriteString(delta)
			continue
		}
		if delta == "" {
			continue
		}
		text.WriteString(delta)
		emitAcpUpdate(win, turnID, "text", delta)
	}
	_ = scanner.Err()
	answer := strings.TrimSpace(text.String())
	if answer == "" && finishReason != "length" {
		answer = strings.TrimSpace(reasoning.String())
		if answer != "" && !idleFired.Load() && !userStopped.Load() && ctx.Err() == nil {
			emitAcpUpdate(win, turnID, "text", answer)
		}
	}
	return classifyOpenAIEnd(ctx, userStopped.Load(), idleFired.Load(), sawDone, finishReason, answer)
}

func classifyOpenAIFailure(parent context.Context, userStopped, idleFired bool, partial string) ChatReply {
	if userStopped {
		return stoppedReply(partial)
	}
	if parent.Err() != nil {
		return ChatReply{OK: false, Message: "已取消。"}
	}
	if idleFired {
		if strings.TrimSpace(partial) == "" {
			return ChatReply{OK: false, Message: "模型服务超时，没有返回内容。"}
		}
		return ChatReply{OK: false, Text: strings.TrimSpace(partial), Message: "模型服务超时，回答可能不完整。"}
	}
	return ChatReply{OK: false, Message: "连不上模型服务，请检查网络或设置里的 API 地址。"}
}

func classifyOpenAIEnd(parent context.Context, userStopped, idleFired, sawDone bool, finishReason, answer string) ChatReply {
	if userStopped {
		return stoppedReply(answer)
	}
	if parent.Err() != nil {
		return ChatReply{OK: false, Message: "已取消。"}
	}
	if idleFired {
		return classifyOpenAIFailure(parent, false, true, answer)
	}
	if finishReason == "length" {
		if strings.TrimSpace(answer) == "" {
			return ChatReply{OK: false, Message: "模型只返回了未完成的推理，没有给出回答。"}
		}
		return ChatReply{OK: false, Text: strings.TrimSpace(answer), Message: "回答被截断了，可能不完整。"}
	}
	if !sawDone && finishReason == "" {
		return incompleteReply(answer)
	}
	if strings.TrimSpace(answer) == "" {
		return ChatReply{OK: false, Message: "模型没有返回文字，请再试一次。"}
	}
	return ChatReply{OK: true, Text: strings.TrimSpace(answer)}
}

// streamHTTP 把非 Agent 的对话交给当前引擎：openai 走兼容通道，其余走 Anthropic。
func streamHTTP(ctx context.Context, sessionKey, turnID, system, user, memoryUser, effort string, maxTokens int64, remember bool) ChatReply {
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
		// 内存会话为空时先从落库历史回填：app 重启后内置引擎的记忆不丢。
		if len(builtinSession(sessionKey)) == 0 {
			builtinRestoreFromDB(sessionKey)
		}
		messages = append(builtinSession(sessionKey), messages...)
	}
	req.Messages = messages
	reply := provider.Stream(ctx, mygo.CallerWindow(ctx), turnID, req)
	// 记忆里只留问答，不留书页上下文，避免上一轮的后文被原样再发出去。
	if reply.OK && remember && sessionKey != "" && strings.TrimSpace(memoryUser) != "" {
		builtinRemember(sessionKey, memoryUser, reply.Text)
	}
	return reply
}
