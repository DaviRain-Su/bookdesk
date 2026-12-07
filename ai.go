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
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

// Ai 把角色对话和查词交给外部 Agent（Pi / Codex 原生协议或 ACP），
// 不装 Agent 时退回内置的 Anthropic Messages API。
//
// API Key 只放在 macOS 钥匙串里（mygo Secrets），绝不写进数据库或仓库。
const (
	keyName             = "anthropic-api-key"
	settingModel        = "ai.model"
	settingBaseURL      = "ai.baseUrl"
	settingEngine       = "ai.engine"
	settingAgentCommand = "ai.agentCommand"
	settingAgentCwd     = "ai.agentCwd"
	defaultModel        = "claude-opus-5-5"
	defaultBaseURL      = "https://api.anthropic.com"
	defaultEngine       = "acp"
	defaultAgentCommand = "pi"
	apiVersion          = "2023-06-01"
)

// 上下文只取「已读范围」：当前可见页 + 之前章节里与人物相关的片段。
const (
	maxSnippets     = 4
	snippetRadius   = 220
	maxSnippetBytes = 2400
	maxVisibleBytes = 3000
)

// Ai 是服务类型。
type Ai struct{}

func readKey() *string {
	raw, err := mygo.Secrets.Get(keyName)
	if err != nil {
		return nil
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func readSetting(key, fallback string) string {
	stored, err := getSetting(key)
	if err != nil || stored == nil {
		return fallback
	}
	trimmed := strings.TrimSpace(*stored)
	if trimmed == "" {
		return fallback
	}
	return trimmed
}

func missingKeyReply() ChatReply {
	return ChatReply{
		OK:      false,
		Message: "还没有配置 API Key。点右上角的设置按钮，把 Anthropic API Key 存进系统钥匙串。",
	}
}

func (Ai) Status(ctx context.Context) (AiStatus, error) {
	running := acpRunningName()
	status := AiStatus{
		HasKey:       readKey() != nil,
		Model:        readSetting(settingModel, defaultModel),
		BaseURL:      readSetting(settingBaseURL, defaultBaseURL),
		Engine:       readSetting(settingEngine, defaultEngine),
		AgentCommand: readSetting(settingAgentCommand, defaultAgentCommand),
		AgentRunning: running != "",
		AgentName:    running,
	}
	return status, nil
}

func (Ai) SetKey(ctx context.Context, key string) error {
	trimmed := strings.TrimSpace(key)
	if trimmed == "" {
		_ = mygo.Secrets.Delete(keyName)
		return nil
	}
	return mygo.Secrets.Set(keyName, []byte(trimmed))
}

func (Ai) ClearKey(ctx context.Context) error {
	_ = mygo.Secrets.Delete(keyName)
	return nil
}

func (Ai) SetConfig(ctx context.Context, model, baseURL, engine, agentCommand string) error {
	model = strings.TrimSpace(model)
	base := strings.TrimSpace(baseURL)
	engine = strings.TrimSpace(engine)
	agentCommand = strings.TrimSpace(agentCommand)

	if model == "" {
		if err := deleteSetting(settingModel); err != nil {
			return err
		}
	} else if err := setSetting(settingModel, model); err != nil {
		return err
	}
	if base == "" {
		if err := deleteSetting(settingBaseURL); err != nil {
			return err
		}
	} else if err := setSetting(settingBaseURL, strings.TrimRight(base, "/")); err != nil {
		return err
	}
	if engine == "" || engine == defaultEngine {
		if err := deleteSetting(settingEngine); err != nil {
			return err
		}
	} else if err := setSetting(settingEngine, engine); err != nil {
		return err
	}
	if agentCommand == "" {
		return deleteSetting(settingAgentCommand)
	}
	return setSetting(settingAgentCommand, agentCommand)
}

func agentConfig() acpConfig {
	command := readSetting(settingAgentCommand, defaultAgentCommand)
	cwd := readSetting(settingAgentCwd, "")
	if cwd == "" {
		cwd = userDataDir + "/agent"
	}
	return acpConfig{command: command, cwd: cwd}
}

// TestAgent 是设置页的「检测」：按当前设置确认 Agent 能启动。
func (Ai) TestAgent(ctx context.Context) (AgentTest, error) {
	config := agentConfig()
	if engine, ok := nativeEngineForCommand(config.command); ok {
		return nativeCheck(ctx, engine, config.command, config.cwd), nil
	}
	return acpStart(ctx, config), nil
}

// WarmUp 提前把外部 Agent 拉起来：打开对话或问 AI 面板时调用，
// 首次提问就省掉启动进程（尤其是走 npx 的适配器）的等待。
// 原生 Agent 一问一进程，没有常驻进程可预热；内置 API 也不用预热。
func (Ai) WarmUp(ctx context.Context) error {
	engine := readSetting(settingEngine, defaultEngine)
	if engine != "acp" {
		return nil
	}
	config := agentConfig()
	if _, ok := nativeEngineForCommand(config.command); ok {
		return nil
	}
	// 有一轮提问正在进行时没必要预热，直接跳过。
	if !acpMu.TryLock() {
		return nil
	}
	defer acpMu.Unlock()
	_, _ = ensureAgent(config)
	return nil
}

// DetectAgents 是设置页的 Agent 列表：检测本机装了哪些已知 ACP Agent。
func (Ai) DetectAgents(ctx context.Context) ([]AgentCandidate, error) {
	return detectAgents(), nil
}

func (Ai) StopAgent(ctx context.Context) error {
	acpStop()
	return nil
}

func (Ai) Cancel(ctx context.Context, turnID string) error {
	nativeCancel(turnID)
	acpCancel(turnID)
	builtinCancel(turnID)
	return nil
}

// ForgetSession 清除某个角色（会话键）的对话记忆。
// 内置 API 的记忆也在这次一起清掉。
func (Ai) ForgetSession(ctx context.Context, sessionKey string) error {
	acpForgetSession(sessionKey)
	builtinForget(sessionKey)
	return nil
}

// normalizeForMatch 去掉标点、空白和符号，把字母转成小写，返回归一化文本，
// 以及每个字符在原文里的字节偏移，用来把匹配位置映射回原文去截片段。
// 书页里的引号、换行和英文大小写不该拦住「之前章节里提到过这段话」的检索。
func normalizeForMatch(text string) (string, []int) {
	var norm strings.Builder
	offsets := make([]int, 0, len(text)/2)
	for i, r := range text {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsNumber(r) {
			norm.WriteRune(unicode.ToLower(r))
			offsets = append(offsets, i)
		}
	}
	return norm.String(), offsets
}

// findNormalized 在 haystack 里找归一化后的 needle（函数内先对 needle 归一化，
// 调用方传原始文字即可），返回匹配首尾在原文里的字节位置。
// needle 归一化后为空（比如全是符号或空白）时返回 false，和旧逻辑里空关键词不匹配保持一致。
func findNormalized(haystack, needle string) (int, int, bool) {
	needle, _ = normalizeForMatch(needle)
	if strings.TrimSpace(needle) == "" {
		return 0, 0, false
	}
	norm, offsets := normalizeForMatch(haystack)
	at := strings.Index(norm, needle)
	if at < 0 {
		return 0, 0, false
	}
	// offsets 与 norm 的字符一一对应：把归一化位置换算回原文字节位置。
	startRune := utf8.RuneCountInString(norm[:at])
	endRune := startRune + utf8.RuneCountInString(needle)
	rawStart := offsets[startRune]
	rawEnd := len(haystack)
	if endRune < len(offsets) {
		rawEnd = offsets[endRune]
	}
	return rawStart, rawEnd, true
}

// buildContext 只拼「已读范围」：当前可见页，加上之前章节里提到这个人物的片段。
// allowFuture 关闭时，绝不读取当前 spine 之后的任何章节。
func buildContext(input ChatInput) string {
	var out strings.Builder
	fmt.Fprintf(&out, "书名：《%s》\n", input.BookTitle)
	if input.ChapterTitle != nil {
		t := strings.TrimSpace(*input.ChapterTitle)
		if t != "" {
			fmt.Fprintf(&out, "读者当前所在章节：%s\n", t)
		}
	}

	var rows []ChapterRangeRow
	var err error
	if input.AllowFuture {
		rows, err = allChapters(input.BookID)
	} else {
		rows, err = chaptersBefore(input.BookID, input.CurrentSpineIndex)
	}
	if err == nil {
		snippetCount := 0
		snippetBytes := 0
		for _, row := range rows {
			if snippetCount >= maxSnippets || snippetBytes >= maxSnippetBytes {
				break
			}
			rawStart, rawEnd, ok := findNormalized(row.Text, input.CharacterName)
			if !ok {
				continue
			}
			rawStart -= snippetRadius
			if rawStart < 0 {
				rawStart = 0
			}
			rawEnd += snippetRadius
			if rawEnd > len(row.Text) {
				rawEnd = len(row.Text)
			}
			start := floorCharBoundary(row.Text, rawStart)
			end := ceilCharBoundary(row.Text, rawEnd)
			prefix := ""
			if start > 0 {
				prefix = "…"
			}
			suffix := ""
			if end < len(row.Text) {
				suffix = "…"
			}
			section := row.SpineIndex + 1
			if section < 1 {
				section = 1
			}
			fmt.Fprintf(&out, "\n【第 %d 节】%s%s%s\n", section, prefix, row.Text[start:end], suffix)
			snippetCount++
			snippetBytes += end - start
		}
	}

	visible := strings.TrimSpace(input.VisibleText)
	if visible != "" {
		cut := ceilCharBoundary(visible, min(len(visible), maxVisibleBytes))
		out.WriteString("\n【读者正在读的这一页】\n")
		out.WriteString(visible[:cut])
		out.WriteString("\n")
	}
	return out.String()
}

func characterSystemPrompt(input ChatInput) string {
	var out strings.Builder
	fmt.Fprintf(&out, `你正在扮演《%s》里的人物「%s」，和一位正在读这本书的读者对话。

规则：
- 只用这个人物的口吻和视角说话，不要跳出角色。
- 只依据下面给出的书中片段和读者正在读的这一页来回答。片段里没有的内容，就说你不知道或记不清，不要编造情节。
- 不要提到「片段」「上下文」「设定」这些词，也不要复述规则本身。
- 用中文回答，简短自然，一般不超过 150 字。`, input.BookTitle, input.CharacterName)
	if input.CharacterDescription != nil {
		d := strings.TrimSpace(*input.CharacterDescription)
		if d != "" {
			fmt.Fprintf(&out, "\n\n读者为这个人物写下的设定：%s", d)
		}
	}
	return out.String()
}

type anthropicMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type anthropicOutputConfig struct {
	Effort string `json:"effort"`
}

type anthropicRequest struct {
	Model        string                `json:"model"`
	MaxTokens    int64                 `json:"max_tokens"`
	System       string                `json:"system"`
	Messages     []anthropicMessage    `json:"messages"`
	OutputConfig anthropicOutputConfig `json:"output_config"`
	Stream       bool                  `json:"stream,omitempty"`
}

type anthropicResponse struct {
	Content []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
	StopReason string `json:"stop_reason"`
	Error      *struct {
		Message string `json:"message"`
	} `json:"error"`
}

var anthropicClient = &http.Client{Timeout: 5 * time.Minute}

// anthropicHTTPError 把非 200 的响应转成给用户看的提示，流式与非流式共用。
func anthropicHTTPError(resp *http.Response, raw []byte) ChatReply {
	var payload anthropicResponse
	if err := json.Unmarshal(raw, &payload); err == nil && payload.Error != nil && payload.Error.Message != "" {
		return ChatReply{OK: false, Message: payload.Error.Message}
	}
	return ChatReply{OK: false, Message: fmt.Sprintf("模型服务返回错误（HTTP %d）。", resp.StatusCode)}
}

// ---------- 内置 API 的会话记忆、停止与流式 ----------

// 内置 API 没有 Agent 那样的会话存储，追问要接得上就得自己记。
// 只放在本次运行的内存里，退出应用就清掉；每轮提问本来就会重发书页上下文，
// 这里只记问答对本身。轮数和字数都设上限，请求不会越滚越大。
const (
	builtinMaxMessages = 16
	builtinMaxChars    = 24000
	builtinTrimChars   = 8000
)

var builtinMu sync.Mutex
var builtinHistory = map[string][]anthropicMessage{}

// trimBuiltinContent 单条内容超长时只留尾部：下一轮提问本来就会重发书页上下文，
// 存进历史的旧上下文意义不大，末尾的问题反而要留着。
func trimBuiltinContent(text string, max int) string {
	if utf8.RuneCountInString(text) <= max {
		return text
	}
	runes := []rune(text)
	return string(runes[len(runes)-max:])
}

func builtinSession(key string) []anthropicMessage {
	builtinMu.Lock()
	defer builtinMu.Unlock()
	stored := builtinHistory[key]
	out := make([]anthropicMessage, len(stored))
	copy(out, stored)
	return out
}

func builtinRemember(key, user, assistant string) {
	builtinMu.Lock()
	defer builtinMu.Unlock()
	turns := append(builtinHistory[key],
		anthropicMessage{Role: "user", Content: trimBuiltinContent(user, builtinTrimChars)},
		anthropicMessage{Role: "assistant", Content: trimBuiltinContent(assistant, builtinTrimChars)})
	if len(turns) > builtinMaxMessages {
		turns = turns[len(turns)-builtinMaxMessages:]
	}
	total := 0
	cut := 0
	for i := len(turns) - 1; i >= 0; i-- {
		total += utf8.RuneCountInString(turns[i].Content)
		if total > builtinMaxChars {
			cut = i + 1
			break
		}
	}
	// 按「user + assistant」成对裁剪，保证历史始终以 user 开头，满足 Anthropic Messages API 要求。
	if cut%2 == 1 {
		cut++
	}
	if cut > len(turns)-2 {
		cut = len(turns) - 2
	}
	if cut < 0 {
		cut = 0
	}
	builtinHistory[key] = turns[cut:]
}

func builtinForget(key string) {
	builtinMu.Lock()
	defer builtinMu.Unlock()
	delete(builtinHistory, key)
}

// 内置 API 的「停止」：turnID 对应一个关闭信号，请求读到信号就中断。
var builtinCancelMu sync.Mutex
var builtinCancels = map[string]chan struct{}{}

func builtinRegister(turnID string) chan struct{} {
	stop := make(chan struct{})
	builtinCancelMu.Lock()
	builtinCancels[turnID] = stop
	builtinCancelMu.Unlock()
	return stop
}

func builtinUnregister(turnID string) {
	builtinCancelMu.Lock()
	delete(builtinCancels, turnID)
	builtinCancelMu.Unlock()
}

func builtinCancel(turnID string) {
	builtinCancelMu.Lock()
	if turnID == "" {
		stops := make([]chan struct{}, 0, len(builtinCancels))
		for id, stop := range builtinCancels {
			stops = append(stops, stop)
			delete(builtinCancels, id)
		}
		builtinCancelMu.Unlock()
		for _, stop := range stops {
			close(stop)
		}
		return
	}
	stop, ok := builtinCancels[turnID]
	if ok {
		delete(builtinCancels, turnID)
	}
	builtinCancelMu.Unlock()
	if ok {
		close(stop)
	}
}

type anthropicStreamEvent struct {
	Type  string `json:"type"`
	Delta *struct {
		Type       string `json:"type"`
		Text       string `json:"text"`
		StopReason string `json:"stop_reason"`
	} `json:"delta"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

// postMessagesStream 调 Messages API 并开流：文字片段一边到一边用 acp:update
// 事件发给前端，前端按 turnId 对齐，和外部 Agent 的流式共用同一条通道。
func postMessagesStream(ctx context.Context, win *mygo.Window, turnID, baseURL, key, model, system, effort string, messages []anthropicMessage, maxTokens int64) ChatReply {
	body, err := json.Marshal(anthropicRequest{
		Model:        model,
		MaxTokens:    maxTokens,
		System:       system,
		Messages:     messages,
		OutputConfig: anthropicOutputConfig{Effort: effort},
		Stream:       true,
	})
	if err != nil {
		return ChatReply{OK: false, Message: "准备请求失败。"}
	}

	// 「停止」按钮：关掉这个 turn 的信号就取消 HTTP 请求，已到的文字照常返回。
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

	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost,
		strings.TrimRight(baseURL, "/")+"/v1/messages", bytes.NewReader(body))
	if err != nil {
		return ChatReply{OK: false, Message: "连不上模型服务，请检查网络或设置里的 API 地址。"}
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set("x-api-key", key)
	req.Header.Set("anthropic-version", apiVersion)

	resp, err := anthropicClient.Do(req)
	if err != nil {
		if reqCtx.Err() != nil {
			return stoppedReply("")
		}
		return ChatReply{OK: false, Message: "连不上模型服务，请检查网络或设置里的 API 地址。"}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 16*1024*1024))
		return anthropicHTTPError(resp, raw)
	}

	var text strings.Builder
	stopReason := ""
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
		var event anthropicStreamEvent
		if err := json.Unmarshal([]byte(payload), &event); err != nil {
			continue
		}
		switch event.Type {
		case "error":
			message := ""
			if event.Error != nil {
				message = event.Error.Message
			}
			if message == "" {
				message = "模型服务返回错误。"
			}
			return ChatReply{OK: false, Message: message}
		case "content_block_delta":
			if event.Delta == nil || event.Delta.Type != "text_delta" || event.Delta.Text == "" {
				continue
			}
			text.WriteString(event.Delta.Text)
			emitAcpUpdate(win, turnID, "text", event.Delta.Text)
		case "message_delta":
			if event.Delta != nil && event.Delta.StopReason != "" {
				stopReason = event.Delta.StopReason
			}
		}
	}
	if err := scanner.Err(); err != nil {
		if reqCtx.Err() != nil {
			return stoppedReply(text.String())
		}
		// 流中途断掉：已经拿到的半截回答照常给，比整个丢掉强。
		if partial := strings.TrimSpace(text.String()); partial != "" {
			return ChatReply{OK: true, Text: partial}
		}
		return ChatReply{OK: false, Message: "模型服务返回了无法解析的内容。"}
	}

	answer := strings.TrimSpace(text.String())
	if stopReason == "refusal" {
		return ChatReply{OK: false, Message: "模型拒绝回答这个问题。"}
	}
	if answer == "" {
		return ChatReply{OK: false, Message: "模型没有返回文字，请再试一次。"}
	}
	return ChatReply{OK: true, Text: answer}
}

func (Ai) Chat(ctx context.Context, input ChatInput) (ChatReply, error) {
	question := strings.TrimSpace(input.Question)
	if question == "" {
		return ChatReply{OK: false, Message: "先写点什么再问吧。"}, nil
	}
	if strings.TrimSpace(input.CharacterName) == "" {
		return ChatReply{OK: false, Message: "这张人物卡还没有名字。"}, nil
	}

	contextText := buildContext(input)
	system := characterSystemPrompt(input)
	user := contextText + "\n\n读者问：" + question

	sessionKey := input.SessionKey
	if sessionKey == "" {
		sessionKey = input.BookID + ":" + input.CharacterName
	}
	engine := readSetting(settingEngine, defaultEngine)
	if engine == "acp" {
		config := agentConfig()
		config.persistSession = true
		if nativeEngine, ok := nativeEngineForCommand(config.command); ok {
			return nativePrompt(ctx, nativeEngine, config.command, config.cwd, sessionKey, input.TurnID, system, user), nil
		}
		return acpPrompt(ctx, config, sessionKey, input.TurnID, system, user), nil
	}

	key := readKey()
	if key == nil {
		return missingKeyReply(), nil
	}
	model := readSetting(settingModel, defaultModel)
	baseURL := readSetting(settingBaseURL, defaultBaseURL)
	messages := append(builtinSession(sessionKey), anthropicMessage{Role: "user", Content: user})
	reply := postMessagesStream(ctx, mygo.CallerWindow(ctx), input.TurnID, baseURL, *key, model, system, "low", messages, 4000)
	if reply.OK {
		builtinRemember(sessionKey, user, reply.Text)
	}
	return reply, nil
}

const wordLookupSystem = `你是一位英语词典助手。用户会给你一个英文单词或短语，以及它所在的句子。
请用简洁的中文给出：
1. 音标（英式或美式均可）
2. 词性与中文释义（结合句子语境，最多 3 条）
3. 一句话说明它在这个句子里的意思
不要展开无关内容，不要输出 Markdown 标题。`

// selectionSystemPrompt 按动作给划选文字配不同的角色。
// 三种动作都只依据给出的书页内容，不替读者写卡片，也不主动扩展成全书总结。
// detailed 是「再详细讲讲」：不再限二百字，把关键的地方展开。
func selectionSystemPrompt(mode, bookTitle string, detailed bool) string {
	switch mode {
	case "explain":
		if detailed {
			return fmt.Sprintf(`你是一位阅读助手。读者正在读《%s》，选中了一段文字，请你深入解释它。
规则：
- 只依据给出的书页内容和选中的文字，不要编造书里没有的情节或背景。
- 把这段话讲透：它在说什么、为什么这样写、有什么背景或隐含的意思；可以分点，长度不限。
- 用中文回答。
- 不要输出 Markdown 标题，不要复述规则本身。`, bookTitle)
		}
		return fmt.Sprintf(`你是一位阅读助手。读者正在读《%s》，选中了一段文字，请你解释它。
规则：
- 只依据给出的书页内容和选中的文字，不要编造书里没有的情节或背景。
- 说清楚这段话在说什么、为什么重要，必要时点出隐含的前提。
- 用中文回答，简洁，一般不超过 200 字。
- 不要输出 Markdown 标题，不要复述规则本身。`, bookTitle)
	case "translate":
		return `你是一位翻译助手。读者选中了一段文字，请把它翻译成中文；如果原文已经是中文，就翻译成英文。
只输出译文，不要解释，不要输出 Markdown 标题。`
	default:
		if detailed {
			return fmt.Sprintf(`你是一位阅读助手。读者正在读《%s》，选中了一段文字并向你提问。
规则：
- 只依据给出的书页内容、选中的文字和读者已经读到的部分回答。书里没有的内容，就说不知道，不要编造。
- 把回答展开讲清楚：来龙去脉、关键细节、书里的依据都可以讲，长度不限。
- 用中文回答。
- 不要输出 Markdown 标题，不要复述规则本身。`, bookTitle)
		}
		return fmt.Sprintf(`你是一位阅读助手。读者正在读《%s》，选中了一段文字并向你提问。
规则：
- 只依据给出的书页内容、选中的文字和读者已经读到的部分回答。书里没有的内容，就说不知道，不要编造。
- 用中文回答，简洁，一般不超过 200 字。
- 不要输出 Markdown 标题，不要复述规则本身。`, bookTitle)
	}
}

// buildSelectionContext 只拼「已读范围」：选中的文字、当前可见页，
// 以及（仅在允许后续章节时）其他章节里提到这段文字的片段。
// 关键词多取几个字符：归一化会去掉标点和空白，太短就定位不准了。
func buildSelectionContext(input SelectionAskInput) string {
	snippetKey := firstRunes(input.Selection, 24)
	base := buildContext(ChatInput{
		BookID:            input.BookID,
		BookTitle:         input.BookTitle,
		CharacterName:     snippetKey,
		VisibleText:       input.VisibleText,
		ChapterTitle:      input.ChapterTitle,
		CurrentSpineIndex: input.CurrentSpineIndex,
		AllowFuture:       input.AllowFuture,
	})
	var out strings.Builder
	out.WriteString(base)
	selection := strings.TrimSpace(input.Selection)
	if selection != "" {
		cut := ceilCharBoundary(selection, min(len(selection), maxVisibleBytes))
		out.WriteString("\n【读者选中的文字】\n")
		out.WriteString(selection[:cut])
		out.WriteString("\n")
	}
	return out.String()
}

// firstRunes 取前 n 个字符，用来在已读章节里找相关片段。
func firstRunes(text string, n int) string {
	count := 0
	for i := range text {
		if count == n {
			return text[:i]
		}
		count++
	}
	return text
}

func (Ai) LookupWord(ctx context.Context, input WordLookupInput) (ChatReply, error) {
	word := strings.TrimSpace(input.Word)
	if word == "" {
		return ChatReply{OK: false, Message: "没有选中要查的词。"}, nil
	}

	user := "单词：" + word
	if input.Sentence != nil {
		s := strings.TrimSpace(*input.Sentence)
		if s != "" {
			cut := ceilCharBoundary(s, min(len(s), 600))
			user = "单词：" + word + "\n所在句子：" + s[:cut]
		}
	}

	engine := readSetting(settingEngine, defaultEngine)
	if engine == "acp" {
		config := agentConfig()
		if nativeEngine, ok := nativeEngineForCommand(config.command); ok {
			// 查词不保存会话：每次都是独立的一问一答。
			return nativePrompt(ctx, nativeEngine, config.command, config.cwd, "", input.TurnID, wordLookupSystem, user), nil
		}
		return acpPrompt(ctx, config, "word-lookup", input.TurnID, wordLookupSystem, user), nil
	}

	key := readKey()
	if key == nil {
		return missingKeyReply(), nil
	}
	model := readSetting(settingModel, defaultModel)
	baseURL := readSetting(settingBaseURL, defaultBaseURL)
	return postMessagesStream(ctx, mygo.CallerWindow(ctx), input.TurnID, baseURL, *key, model, wordLookupSystem, "low", []anthropicMessage{{Role: "user", Content: user}}, 2000), nil
}

// Ask 处理划选文字后的「问 AI / 解释 / 翻译」。
// 发送范围沿用人物对话的约束：只带当前可见页和已读范围内的片段。
func (Ai) Ask(ctx context.Context, input SelectionAskInput) (ChatReply, error) {
	selection := strings.TrimSpace(input.Selection)
	if selection == "" {
		return ChatReply{OK: false, Message: "先选中一段文字。"}, nil
	}
	mode := strings.TrimSpace(input.Mode)
	if mode != "explain" && mode != "translate" {
		mode = "ask"
	}
	question := strings.TrimSpace(input.Question)
	if mode == "ask" && question == "" {
		return ChatReply{OK: false, Message: "先写点什么再问吧。"}, nil
	}

	contextText := buildSelectionContext(input)
	system := selectionSystemPrompt(mode, input.BookTitle, input.Detailed)
	user := contextText
	switch mode {
	case "explain":
		user += "\n\n请解释这段文字。"
	case "translate":
		user += "\n\n请翻译这段文字。"
	default:
		user += "\n\n读者问：" + question
	}

	sessionKey := input.SessionKey
	if sessionKey == "" {
		sessionKey = "selection-ask"
	}
	engine := readSetting(settingEngine, defaultEngine)
	if engine == "acp" {
		config := agentConfig()
		config.persistSession = true
		if nativeEngine, ok := nativeEngineForCommand(config.command); ok {
			return nativePrompt(ctx, nativeEngine, config.command, config.cwd, sessionKey, input.TurnID, system, user), nil
		}
		return acpPrompt(ctx, config, sessionKey, input.TurnID, system, user), nil
	}

	key := readKey()
	if key == nil {
		return missingKeyReply(), nil
	}
	model := readSetting(settingModel, defaultModel)
	baseURL := readSetting(settingBaseURL, defaultBaseURL)
	effort := "low"
	maxTokens := int64(4000)
	if input.Detailed {
		effort = "medium"
		maxTokens = 8000
	}
	messages := append(builtinSession(sessionKey), anthropicMessage{Role: "user", Content: user})
	reply := postMessagesStream(ctx, mygo.CallerWindow(ctx), input.TurnID, baseURL, *key, model, system, effort, messages, maxTokens)
	if reply.OK {
		builtinRemember(sessionKey, user, reply.Text)
	}
	return reply, nil
}
