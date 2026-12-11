package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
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
	openAICompatKey     = "openai-compat-key"
	settingModel        = "ai.model"
	settingBaseURL      = "ai.baseUrl"
	settingEngine       = "ai.engine"
	settingAgentCommand = "ai.agentCommand"
	settingAgentCwd     = "ai.agentCwd"
	settingOpenAIModel  = "ai.openai.model"
	settingOpenAIBase   = "ai.openai.baseUrl"
	defaultModel        = "claude-opus-5-5"
	defaultBaseURL      = "https://api.anthropic.com"
	defaultEngine       = "acp"
	defaultAgentCommand = "pi"
	engineOpenAI        = "openai"
	apiVersion          = "2023-06-01"
)

// 上下文只取「已读范围」：当前可见页 + 之前章节里与人物相关的片段。
const (
	maxSnippets     = 4
	snippetRadius   = 220
	maxSnippetBytes = 2400
	maxVisibleBytes = 3000
	// maxGuardedBytes 封住「本章开头到当前页末尾」。超长时只留靠近当前页的尾部，
	// 仍然不会带上这一页之后的文字。
	maxGuardedBytes = 8000
	// maxTrustedPageBytes 以内、并且段数不超过一页时，整段相信。
	// 大字号的一页能放下。段数更多的是整章，只留开头几段。
	maxTrustedPageBytes = 6000
	maxPageUnits        = 6
)

// spoilerGuardInstruction 是每条阅读类系统提示里的固定段。
// 它降低模型用先验知识剧透的概率，但不能挡住模型记得的名著情节。
const spoilerGuardInstruction = `读者只读到了【已读范围】里的文字。不得透露、暗示或推测此范围之外的情节、人物结局和后文；如果问题需要后文才能回答，回答「这要读到后面才知道」，不要给线索。你对这本书的先验知识同样适用这条规则。`

// Ai 是服务类型。
type Ai struct{}

func readSecret(name string) *string {
	raw, err := mygo.Secrets.Get(name)
	if err != nil {
		return nil
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func readKey() *string {
	return readSecret(keyName)
}

// openAICompatKeyReader 测试可以换成不碰钥匙串的实现。空 Key 是合法的：
// 本地 Ollama / LM Studio 不需要 Authorization。
var openAICompatKeyReader = func() *string {
	return readSecret(openAICompatKey)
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
		HasKey:        readKey() != nil,
		Model:         readSetting(settingModel, defaultModel),
		BaseURL:       readSetting(settingBaseURL, defaultBaseURL),
		Engine:        readSetting(settingEngine, defaultEngine),
		AgentCommand:  readSetting(settingAgentCommand, defaultAgentCommand),
		AgentRunning:  running != "",
		AgentName:     running,
		OpenAIModel:   readSetting(settingOpenAIModel, ""),
		OpenAIBaseURL: readSetting(settingOpenAIBase, ""),
		HasOpenAIKey:  openAICompatKeyReader() != nil,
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
		if err := deleteSetting(settingAgentCommand); err != nil {
			return err
		}
	} else if err := setSetting(settingAgentCommand, agentCommand); err != nil {
		return err
	}
	return nil
}

// SetOpenAIConfig 保存 OpenAI 兼容通道的模型和 /v1 根地址，不改 Anthropic 的配置。
func (Ai) SetOpenAIConfig(ctx context.Context, model, baseURL string) error {
	model = strings.TrimSpace(model)
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if model == "" {
		if err := deleteSetting(settingOpenAIModel); err != nil {
			return err
		}
	} else if err := setSetting(settingOpenAIModel, model); err != nil {
		return err
	}
	if base == "" {
		return deleteSetting(settingOpenAIBase)
	}
	return setSetting(settingOpenAIBase, base)
}

// SetOpenAIKey 把 OpenAI 兼容通道的 Key 放进钥匙串。空字符串表示删除。
// 本地 Ollama / LM Studio 可以不调用它。
func (Ai) SetOpenAIKey(ctx context.Context, key string) error {
	trimmed := strings.TrimSpace(key)
	if trimmed == "" {
		_ = mygo.Secrets.Delete(openAICompatKey)
		return nil
	}
	return mygo.Secrets.Set(openAICompatKey, []byte(trimmed))
}

// ClearOpenAIKey 从钥匙串删掉 OpenAI 兼容通道的 Key。
func (Ai) ClearOpenAIKey(ctx context.Context) error {
	_ = mygo.Secrets.Delete(openAICompatKey)
	return nil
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

// TestConnection 用当前引擎（内置 API 或 OpenAI 兼容）发一个最小请求，
// 让用户配完立刻知道通不通，不用等到第一次问答才报错。
// 外部 Agent 的可用性走 TestAgent（真实拉起适配器），这里只管 HTTP 通道。
func (Ai) TestConnection(ctx context.Context) (TestReply, error) {
	reply := streamHTTP(ctx, "", "", "ping", "回复 pong 两个字母即可。", "", "low", 16, false)
	if reply.OK {
		return TestReply{OK: true, Message: "连接正常。"}, nil
	}
	return TestReply{OK: false, Message: reply.Message}, nil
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
// 内置 API 的记忆和落库的历史都在这次一起清掉。
func (Ai) ForgetSession(ctx context.Context, sessionKey string) error {
	acpForgetSession(sessionKey)
	builtinForget(sessionKey)
	if err := deleteChatSession(sessionKey); err != nil {
		return err
	}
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

// capToPageEnd 取 chapter[:end]，超长时只留尾部。end 之后的文字不会进入结果。
func capToPageEnd(chapter string, end, limit int) string {
	if end < 0 {
		end = 0
	}
	if end > len(chapter) {
		end = len(chapter)
	}
	end = ceilCharBoundary(chapter, end)
	prefix := chapter[:end]
	if limit > 0 && len(prefix) > limit {
		start := floorCharBoundary(prefix, len(prefix)-limit)
		// 对齐到字符边界时可能多出几个字节，再往前丢掉完整字符，直到不超过上限。
		for start < len(prefix) && len(prefix)-start > limit {
			_, size := utf8.DecodeRuneInString(prefix[start:])
			if size <= 0 {
				break
			}
			start += size
		}
		prefix = prefix[start:]
	}
	return strings.TrimSpace(prefix)
}

// pageNeedle 只相信客户端「可见页」开头的一页那么长。
// epub.js 分页时 iframe 和整章一样宽，客户端可能把整章都交过来。
// 用整章去定位会把页尾锚在章末，超长截断再留下结局。多出来的尾巴直接丢掉。
func cutToByteLimit(text string, limit int) string {
	if text == "" || limit <= 0 {
		return ""
	}
	if len(text) <= limit {
		return text
	}
	end := 0
	for end < len(text) {
		_, size := utf8.DecodeRuneInString(text[end:])
		if size <= 0 || end+size > limit {
			break
		}
		end += size
	}
	return strings.TrimSpace(text[:end])
}

func firstParagraphs(text string, n int) string {
	chunks := newlineParagraphs(text)
	if len(chunks) > n {
		chunks = chunks[:n]
	}
	return cutToByteLimit(strings.Join(chunks, "\n"), 900)
}

// pageNeedle 相信一页以内的文字。真实客户端会把空白压成空格，一页里没有换行，
// 不能按句号当成很多段。只有客户端交来的换行分段超过一页，或整段长过一页，才截短。
func pageNeedle(visible string) string {
	visible = strings.TrimSpace(visible)
	if visible == "" {
		return ""
	}
	paragraphs := newlineParagraphs(visible)
	if len(paragraphs) > maxPageUnits {
		return firstParagraphs(visible, maxPageUnits)
	}
	if len(visible) > maxTrustedPageBytes {
		if len(paragraphs) > 1 {
			return firstParagraphs(visible, maxPageUnits)
		}
		return cutToByteLimit(visible, maxTrustedPageBytes)
	}
	return visible
}

func newlineParagraphs(text string) []string {
	parts := strings.FieldsFunc(text, func(r rune) bool { return r == '\n' || r == '\r' })
	var chunks []string
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			chunks = append(chunks, part)
		}
	}
	if len(chunks) == 0 && strings.TrimSpace(text) != "" {
		return []string{strings.TrimSpace(text)}
	}
	return chunks
}

// visiblePageExcerpt 是真正附在请求里的「这一页」，同样不超过一页。
func visiblePageExcerpt(visible string) string {
	return pageNeedle(visible)
}

// readThroughPage 取当前 spine 从开头到可见页末尾的文字。
// 定位失败时返回 false：调用方只能发送客户端已经看见的那一页，不能改发整章。
func readThroughPage(chapter, visible string, limit int) (string, bool) {
	visible = pageNeedle(visible)
	if strings.TrimSpace(chapter) == "" || visible == "" {
		return "", false
	}
	if _, end, ok := findNormalized(chapter, visible); ok {
		text := capToPageEnd(chapter, end, limit)
		return text, text != ""
	}
	head := strings.TrimSpace(firstRunes(visible, 40))
	if head == "" {
		return "", false
	}
	start, headEnd, ok := findNormalized(chapter, head)
	if !ok {
		return "", false
	}
	tail := strings.TrimSpace(lastRunes(visible, 40))
	// 只在页首之后、大约一页的窗口里找页尾。窗口不延伸到章末，
	// 避免页尾这句话在后文再出现时把结局一起带上。
	if tail != "" && tail != head {
		windowEnd := start + len(visible) + len(tail) + 64
		if windowEnd > len(chapter) {
			windowEnd = len(chapter)
		}
		windowEnd = ceilCharBoundary(chapter, windowEnd)
		if _, relEnd, found := findNormalized(chapter[start:windowEnd], tail); found {
			text := capToPageEnd(chapter, start+relEnd, limit)
			return text, text != ""
		}
	}
	text := capToPageEnd(chapter, headEnd, limit)
	return text, text != ""
}

// buildContext 只拼「已读范围」：当前章从开头到这一页末尾，加上之前章节里的相关片段。
// allowFuture 关闭时，不读取当前页之后的文字，也不读取当前 spine 之后的章节。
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

	// 默认停在当前页末尾。找不到这一页在章节里的位置时，不改发整章，只靠下面的可见页。
	if !input.AllowFuture {
		if row, ok, err := chapterAt(input.BookID, input.CurrentSpineIndex); err == nil && ok {
			if prefix, found := readThroughPage(row.Text, input.VisibleText, maxGuardedBytes); found {
				out.WriteString("\n【本章已读到这里】\n")
				out.WriteString(prefix)
				out.WriteString("\n")
			}
		}
	}

	if visible := visiblePageExcerpt(input.VisibleText); visible != "" {
		out.WriteString("\n【读者正在读的这一页】\n")
		out.WriteString(visible)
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
	return withSpoilerGuard(out.String())
}

func withSpoilerGuard(prompt string) string {
	return strings.TrimSpace(prompt) + "\n\n" + spoilerGuardInstruction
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

var (
	builtinMu      sync.Mutex
	builtinHistory = map[string][]anthropicMessage{}
)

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

// builtinRestoreFromDB 把落库的历史回填进内置记忆：app 重启后内置引擎的
// 内存会话已丢，继续对话时模型看到的上下文要和对话列表里显示的一致。
// 上限与裁剪规则和 builtinRemember 相同（消息数、总字数、按 user/assistant
// 成对、以 user 开头）。失败时静默：没有回填也能继续对话，只是模型少了
// 旧上下文。
func builtinRestoreFromDB(key string) {
	rows, err := chatMessagesForSession(key)
	if err != nil || len(rows) == 0 {
		return
	}
	turns := make([]anthropicMessage, 0, len(rows))
	for _, r := range rows {
		if r.Role != "user" && r.Role != "assistant" {
			continue
		}
		turns = append(turns, anthropicMessage{Role: r.Role, Content: trimBuiltinContent(r.Text, builtinTrimChars)})
	}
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
	if cut%2 == 1 {
		cut++
	}
	if cut > len(turns)-2 {
		cut = len(turns) - 2
	}
	if cut < 0 {
		cut = 0
	}
	builtinMu.Lock()
	defer builtinMu.Unlock()
	// 会话进行中别覆盖：回填只发生在内存为空时，调用方已保证，
	// 这里再加一道防并发覆盖。
	if len(builtinHistory[key]) == 0 {
		builtinHistory[key] = turns[cut:]
	}
}

// 内置 API 的「停止」：turnID 对应一个关闭信号，请求读到信号就中断。
var (
	builtinCancelMu sync.Mutex
	builtinCancels  = map[string]chan struct{}{}
)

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
	sessionKey = bindReadingSession(sessionKey, input.BookID, input.CurrentSpineIndex, input.AllowFuture, input.VisibleText)
	engine := readSetting(settingEngine, defaultEngine)
	if engine == "acp" {
		config := agentConfig()
		config.persistSession = true
		if nativeEngine, ok := nativeEngineForCommand(config.command); ok {
			return nativePrompt(ctx, nativeEngine, config.command, config.cwd, sessionKey, input.TurnID, system, user), nil
		}
		return acpPrompt(ctx, config, sessionKey, input.TurnID, system, user), nil
	}

	return streamHTTP(ctx, sessionKey, input.TurnID, system, user, question, "low", 4000, true), nil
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
// 每条提示都带同一段防剧透指令。
func selectionSystemPrompt(mode, bookTitle string, detailed bool) string {
	return withSpoilerGuard(selectionPromptBody(mode, bookTitle, detailed))
}

func selectionPromptBody(mode, bookTitle string, detailed bool) string {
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

// buildSelectionContext 只拼「已读范围」：选中的文字、本章开头到当前页末尾，
// 以及之前章节里提到这段文字的片段。允许后续章节时，才检索后面的章节。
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

func lastRunes(text string, n int) string {
	if n <= 0 || text == "" {
		return ""
	}
	count := utf8.RuneCountInString(text)
	if count <= n {
		return text
	}
	skip := count - n
	i := 0
	for skip > 0 {
		_, size := utf8.DecodeRuneInString(text[i:])
		if size <= 0 {
			break
		}
		i += size
		skip--
	}
	return text[i:]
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

	return streamHTTP(ctx, "", input.TurnID, wordLookupSystem, user, "", "low", 2000, false), nil
}

// selectionUserMessage 是 Ask 真正发给模型的系统提示和用户消息。
// 泄密探针断言的就是这份文字，不能在 Ask 里再拼后文。
func selectionUserMessage(input SelectionAskInput) (system, user string) {
	mode := strings.TrimSpace(input.Mode)
	if mode != "explain" && mode != "translate" {
		mode = "ask"
	}
	system = selectionSystemPrompt(mode, input.BookTitle, input.Detailed)
	user = buildSelectionContext(input)
	switch mode {
	case "explain":
		if q := strings.TrimSpace(input.Question); q != "" && q != "解释这段文字" {
			user += "\n\n读者问：" + q
		} else {
			user += "\n\n请解释这段文字。"
		}
	case "translate":
		if q := strings.TrimSpace(input.Question); q != "" && q != "翻译这段文字" {
			user += "\n\n读者问：" + q
		} else {
			user += "\n\n请翻译这段文字。"
		}
	default:
		user += "\n\n读者问：" + strings.TrimSpace(input.Question)
	}
	return system, user
}

// selectionMemoryText 是写进会话记忆的那一句，不含书页上下文。
// 追问要记得问答，但不能把上一轮的后文再贴回去。
// bindReadingSession 把章节和「允许后续章节」写进会话键。
// 同一章里往回翻、离开再回来、或重启后停在更早的位置时，忘掉已经看过更后面的会话。
const settingReadFurthest = "ai.readFurthest"

func scopedReadingKey(base string, spine int64, allowFuture bool) string {
	flag := "here"
	if allowFuture {
		flag = "future"
	}
	base = strings.TrimSpace(base)
	if base == "" {
		base = "session"
	}
	return fmt.Sprintf("%s\x1f%d\x1f%s", base, spine, flag)
}

func readFurthest(scoped string) (int, bool, bool) {
	stored, err := getSetting(settingReadFurthest + "\x1f" + scoped)
	if err != nil || stored == nil {
		return 0, false, false
	}
	n, err := strconv.Atoi(strings.TrimSpace(*stored))
	if err != nil {
		return 0, false, true
	}
	return n, true, false
}

func writeFurthest(scoped string, pos int) {
	_ = setSetting(settingReadFurthest+"\x1f"+scoped, strconv.Itoa(pos))
}

func locateVisible(chapter, visible string) (int, bool) {
	chapter = toSimplified(chapter)
	needle := strings.TrimSpace(toSimplified(pageNeedle(visible)))
	if needle == "" {
		return 0, false
	}
	if start, _, found := findNormalized(chapter, needle); found {
		return start, true
	}
	head := strings.TrimSpace(firstRunes(needle, 24))
	if head == "" {
		return 0, false
	}
	start, _, found := findNormalized(chapter, head)
	return start, found
}

func visibleOffset(bookID string, spine int64, visible string) (int, bool) {
	bookID = strings.TrimSpace(bookID)
	if bookID == "" || strings.TrimSpace(visible) == "" {
		return 0, false
	}
	row, ok, err := chapterAt(bookID, spine)
	if err != nil || !ok {
		return 0, false
	}
	return locateVisible(row.Text, visible)
}

func readingSessionExists(scoped string) bool {
	if len(builtinSession(scoped)) > 0 {
		return true
	}
	if storedSessionID(nativePi, scoped) != "" || storedSessionID(nativeCodex, scoped) != "" {
		return true
	}
	acpKillMu.Lock()
	agent := acpCurrent
	acpKillMu.Unlock()
	if agent != nil && cachedSession(agent, scoped) != "" {
		return true
	}
	return settingLikeExists(escapeLike(settingSessionPrefix) + "\x1f%\x1f" + escapeLike(scoped))
}

func forgetReadingSession(scoped string) {
	acpForgetSession(scoped)
	builtinForget(scoped)
}

var (
	readingSessionMu  sync.Mutex
	lastScopedSession = map[string]string{}
	// readingSessionHook 和 afterFurthestRead 只给测试用，调用时已经拿着 readingSessionMu。
	readingSessionHook func()
	afterFurthestRead  func()
)

func bindReadingSession(base, bookID string, spine int64, allowFuture bool, visible string) string {
	scoped := scopedReadingKey(base, spine, allowFuture)
	logical := strings.TrimSpace(base)
	if logical == "" {
		logical = "session"
	}
	readingSessionMu.Lock()
	defer readingSessionMu.Unlock()
	if readingSessionHook != nil {
		readingSessionHook()
	}
	prev := lastScopedSession[logical]
	lastScopedSession[logical] = scoped
	if prev != "" && prev != scoped {
		forgetReadingSession(prev)
	}
	pos, posOK := visibleOffset(bookID, spine, visible)
	if !posOK {
		if readingSessionExists(scoped) {
			forgetReadingSession(scoped)
		}
		return scoped
	}
	furthest, found, corrupt := readFurthest(scoped)
	if afterFurthestRead != nil {
		afterFurthestRead()
	}
	forget := false
	if !found || corrupt {
		forget = readingSessionExists(scoped)
	} else if pos < furthest {
		forget = true
	}
	if forget {
		forgetReadingSession(scoped)
	}
	if !found || corrupt || furthest != pos {
		writeFurthest(scoped, pos)
	}
	return scoped
}

func selectionMemoryText(input SelectionAskInput) string {
	q := strings.TrimSpace(input.Question)
	switch strings.TrimSpace(input.Mode) {
	case "explain":
		if q == "" || q == "解释这段文字" {
			return "解释这段文字"
		}
		return q
	case "translate":
		if q == "" || q == "翻译这段文字" {
			return "翻译这段文字"
		}
		return q
	default:
		return q
	}
}

// Ask 处理划选文字后的「问 AI / 解释 / 翻译」。
// 默认只带本章开头到当前页末尾、选中的文字，以及之前章节里的相关片段。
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
	input.Mode = mode
	input.Question = question
	system, user := selectionUserMessage(input)

	sessionKey := input.SessionKey
	if sessionKey == "" {
		sessionKey = "selection-ask"
	}
	sessionKey = bindReadingSession(sessionKey, input.BookID, input.CurrentSpineIndex, input.AllowFuture, input.VisibleText)
	engine := readSetting(settingEngine, defaultEngine)
	if engine == "acp" {
		config := agentConfig()
		config.persistSession = true
		if nativeEngine, ok := nativeEngineForCommand(config.command); ok {
			return nativePrompt(ctx, nativeEngine, config.command, config.cwd, sessionKey, input.TurnID, system, user), nil
		}
		return acpPrompt(ctx, config, sessionKey, input.TurnID, system, user), nil
	}

	effort := "low"
	maxTokens := int64(4000)
	if input.Detailed {
		effort = "medium"
		maxTokens = 8000
	}
	return streamHTTP(ctx, sessionKey, input.TurnID, system, user, selectionMemoryText(input), effort, maxTokens, true), nil
}

const diagramSystemBase = `你是一位擅长「边讲边画」的阅读图解助手。请根据给定的读书内容或问题，输出一个严格符合 JSON 格式的轻量手绘动态图解剧本，只输出 JSON（不要附带 Markdown 说明文字）。

逻辑画布固定为 960 x 540（左上角为 0,0，顶部标题占 y 0..48，底部字幕占 y 468..540，请把所有图形和文字放在 x 36..924、y 60..456 内）。

设计原则（请先想清结构再下笔）：
1. 先选最贴切的结构（structure）：
   - "timeline"：历史事件/剧情发展，一条横向主轴 + 上下交替事件卡片
   - "relations"：人物/势力关系，节点居中或环形排布，箭头写清关系
   - "flow"：因果流程/机制，从左到右 2~4 个阶段，用 send 演示流转
   - "comparison"：概念/观点对比，左右对称两栏，颜色区分
   - "evolution"：同一画面的状态演变，用 update 改色/改字/变淡（opacity: 35）
2. 边讲边画：3~6 个 step，每个 step 的 say 是 1 句简短中文（12~34 字），do 里的动作通过 "at" 锚定到 say 里的原词（按出现顺序排列）。
3. 画面克制：画布只写关键词/短标签（每框不超过 14 字），完整解释放进 say 字幕；元素间距留足 32~48 像素，避免框体半重叠、文字撑破框、箭头穿过非端点框体或互相交叉（需要绕行时给箭头加 "via": [[x,y]]）。
4. 箭头只能连接已经添加在画布上的元素 id，所以先 add 两端再 add arrow。

JSON Schema：
{
  "diagram": 1,
  "title": "简短标题（6~16字）",
  "structure": "timeline | relations | flow | comparison | evolution",
  "steps": [
    {
      "say": "这一步的解说字幕。",
      "do": [
        { "at": "字幕里的词", "add": { "id": "a", "type": "rectangle", "x": 80, "y": 170, "width": 200, "height": 90, "label": "关键词", "color": "blue" } },
        { "at": "后面的词", "add": { "id": "b", "type": "ellipse", "x": 660, "y": 170, "width": 200, "height": 90, "label": "结果", "color": "teal" } },
        { "add": { "id": "l1", "type": "arrow", "from": "a", "to": "b", "label": "推动", "color": "orange" } },
        { "send": { "along": "l1", "color": "red" } }
      ],
      "pause": 0.4
    }
  ]
}

支持的元素 type：
- rectangle / ellipse / diamond：必填 id, x, y, width, height；可选 label, fontSize(默认18), color, refCardIds(可选字符串数组，当这个框综合或对应了画布上已有的卡片 [cardId] 时，把对应的 cardId 写进 refCardIds，方便铺到画布时自动连回原卡)
- text：必填 id, x, y, text；可选 fontSize(默认18), textAlign("left"|"center"|"right"), color
- arrow：必填 id, from(元素id或[x,y]), to(元素id或[x,y])；可选 via([[x,y],...]), label, strokeStyle("solid"|"dashed"|"dotted"), color
- line：必填 id, points([[x,y],...])；可选 closed(boolean), strokeStyle, strokeWidth, color

多书分析提示：若给出了多本书或多本不同出处的卡片，请在框体标签或颜色里清晰区分书名出处（例如每本书用一个固定颜色），并突出跨书的对照、呼应或演进关系。

支持的动作动词（每个 action 只能有一个）：
- add：单个元素或元素数组；可选 enter("draw"|"fade"|"none")
- update：单个或数组 { id, x, y, dx, dy, width, height, label, text, color, strokeStyle, opacity }
- remove：元素 id 或数组
- pulse：元素 id 或数组（短暂强调）
- send：连线 id 或 { along, color, reverse }（光点沿连线流动）

可用 color：ink, blue, teal, green, yellow, orange, red, violet, gray。`

func diagramBookContexts(input DiagramInput) []DiagramBookContext {
	var list []DiagramBookContext
	seen := map[string]bool{}
	for _, b := range input.Books {
		id := strings.TrimSpace(b.BookID)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		list = append(list, b)
	}
	if len(list) == 0 && strings.TrimSpace(input.BookID) != "" {
		list = append(list, DiagramBookContext{
			BookID:            input.BookID,
			BookTitle:         input.BookTitle,
			VisibleText:       input.VisibleText,
			ChapterTitle:      input.ChapterTitle,
			CurrentSpineIndex: input.CurrentSpineIndex,
		})
	}
	return list
}

func appendBookDiagramContext(out *strings.Builder, book DiagramBookContext, snippetKey string, allowFuture bool, maxFallbackBytes int) {
	ctxText := buildContext(ChatInput{
		BookID:            book.BookID,
		BookTitle:         book.BookTitle,
		CharacterName:     snippetKey,
		VisibleText:       book.VisibleText,
		ChapterTitle:      book.ChapterTitle,
		CurrentSpineIndex: book.CurrentSpineIndex,
		AllowFuture:       allowFuture,
	})
	out.WriteString(ctxText)

	// 当选中的书尚未在当前画布/阅读器里打开（VisibleText 为空）时，
	// 仍严格在「已读范围」内补充已读前几章摘要，避免给模型发空白正文。
	if strings.TrimSpace(book.VisibleText) == "" {
		var fallbackRows []ChapterRangeRow
		var err error
		if allowFuture {
			fallbackRows, err = allChapters(book.BookID)
		} else {
			fallbackRows, err = chaptersBefore(book.BookID, book.CurrentSpineIndex)
		}
		if err == nil && len(fallbackRows) > 0 {
			startIdx := len(fallbackRows) - 3
			if startIdx < 0 {
				startIdx = 0
			}
			written := 0
			out.WriteString("\n【已读前文节选】\n")
			for _, row := range fallbackRows[startIdx:] {
				if written >= maxFallbackBytes {
					break
				}
				remain := maxFallbackBytes - written
				excerpt := cutToByteLimit(strings.TrimSpace(row.Text), min(1400, remain))
				if excerpt == "" {
					continue
				}
				section := row.SpineIndex + 1
				if section < 1 {
					section = 1
				}
				fmt.Fprintf(out, "第 %d 节：%s\n", section, excerpt)
				written += len(excerpt)
			}
		}
	}

	// 自动带入读者在这本书里的个人划线和评论（即使还没拖上画布），
	// allowFuture 关闭时严格按已读范围过滤，防止带入后续章节的划线造成剧透。
	bookID := book.BookID
	if highlights, err := listHighlights(&bookID); err == nil && len(highlights) > 0 {
		var currentChapterPrefix string
		hasCurrentPrefix := false
		if !allowFuture && strings.TrimSpace(book.VisibleText) != "" {
			if row, ok, err := chapterAt(book.BookID, book.CurrentSpineIndex); err == nil && ok {
				if prefix, found := readThroughPage(row.Text, book.VisibleText, maxGuardedBytes); found {
					currentChapterPrefix = prefix
					hasCurrentPrefix = true
				}
			}
		}
		var kept []Highlight
		for _, h := range highlights {
			quote := strings.TrimSpace(h.Text)
			if quote == "" {
				continue
			}
			if !allowFuture {
				if h.Location.SpineIndex > book.CurrentSpineIndex {
					continue
				}
				if h.Location.SpineIndex == book.CurrentSpineIndex {
					if hasCurrentPrefix {
						if _, _, ok := findNormalized(currentChapterPrefix, quote); !ok {
							continue
						}
					} else if strings.TrimSpace(book.VisibleText) != "" {
						if _, _, ok := findNormalized(book.VisibleText, quote); !ok {
							continue
						}
					} else {
						// 未打开书页且无可见页锚点时，只带入严格早于当前章节的划线，避免剧透本章后文。
						continue
					}
				}
			}
			kept = append(kept, h)
		}
		if len(kept) > 0 {
			maxHighlights := 12
			if len(kept) > maxHighlights {
				kept = kept[:maxHighlights]
			}
			maxBytes := min(2200, maxFallbackBytes)
			written := 0
			out.WriteString("\n【读者在这本书里的划线与笔记】\n")
			for _, h := range kept {
				if written >= maxBytes {
					break
				}
				quote := cutToByteLimit(strings.TrimSpace(h.Text), 320)
				if quote == "" {
					continue
				}
				chapter := ""
				if h.Location.PageLabel != nil {
					chapter = strings.TrimSpace(*h.Location.PageLabel)
				}
				line := "- "
				if chapter != "" {
					line += "（" + chapter + "）"
				}
				line += "「" + quote + "」"
				if h.Comment != nil {
					if c := cutToByteLimit(strings.TrimSpace(*h.Comment), 240); c != "" {
						line += " —— 读者笔记：" + c
					}
				}
				line += "\n"
				out.WriteString(line)
				written += len(line)
			}
		}
	}
}

func diagramUserMessage(input DiagramInput) (system, user string) {
	books := diagramBookContexts(input)
	system = diagramSystemBase
	if len(books) > 0 {
		system = withSpoilerGuard(diagramSystemBase)
	}

	var out strings.Builder
	if len(books) > 0 {
		snippetKey := firstRunes(strings.TrimSpace(input.Selection), 24)
		if snippetKey == "" {
			snippetKey = firstRunes(strings.TrimSpace(input.Prompt), 24)
		}
		// 多本书时分摊单本节选预算，控制总上下文精炼。
		perBookBudget := 3600
		if len(books) > 1 {
			perBookBudget = max(1200, 4800/len(books))
		}
		for i, book := range books {
			if len(books) > 1 {
				fmt.Fprintf(&out, "\n=== 参考书籍 %d ===\n", i+1)
			}
			appendBookDiagramContext(&out, book, snippetKey, input.AllowFuture, perBookBudget)
		}
	}

	if sel := strings.TrimSpace(input.Selection); sel != "" {
		cut := ceilCharBoundary(sel, min(len(sel), maxVisibleBytes))
		out.WriteString("\n【选中的原文】\n")
		out.WriteString(sel[:cut])
		out.WriteString("\n")
	}
	if exp := strings.TrimSpace(input.Explanation); exp != "" {
		cut := ceilCharBoundary(exp, min(len(exp), 3200))
		out.WriteString("\n【已有解释】\n")
		out.WriteString(exp[:cut])
		out.WriteString("\n")
	}
	if cards := strings.TrimSpace(input.CardContext); cards != "" {
		cut := ceilCharBoundary(cards, min(len(cards), 6000))
		out.WriteString("\n【画布上的参考卡片（每张卡片带 [id] 与出处；若图解中的框直接综合了某些卡片，请在框体上填 refCardIds）】\n")
		out.WriteString(cards[:cut])
		out.WriteString("\n")
	}
	if existing := strings.TrimSpace(input.ExistingScript); existing != "" {
		cut := ceilCharBoundary(existing, min(len(existing), 12000))
		out.WriteString("\n【当前图解 JSON】\n")
		out.WriteString(existing[:cut])
		out.WriteString("\n")
	}

	if feedback := strings.TrimSpace(input.CheckFeedback); feedback != "" {
		out.WriteString("\n【静态几何检查发现的问题，请一并修复并输出完整修正后的 JSON】\n")
		out.WriteString(feedback)
		out.WriteString("\n")
	}

	prompt := strings.TrimSpace(input.Prompt)
	if prompt == "" {
		if strings.TrimSpace(input.ExistingScript) != "" && strings.TrimSpace(input.CheckFeedback) != "" {
			prompt = "请修复上面静态检查指出的问题，保持原本内容和风格，只输出修正后的完整 JSON。"
		} else {
			prompt = "请把上面这段阅读内容画成一张清晰的动态图解。"
		}
	}
	out.WriteString("\n【读者要求】\n")
	out.WriteString(prompt)
	return system, strings.TrimSpace(out.String())
}

// Diagram 根据读书内容、选中卡片或微调指令生成手绘动态图解 JSON。
// 每次独立请求，不污染角色对话或划选问答会话记忆。
func (Ai) Diagram(ctx context.Context, input DiagramInput) (ChatReply, error) {
	if strings.TrimSpace(input.Prompt) == "" &&
		strings.TrimSpace(input.Selection) == "" &&
		strings.TrimSpace(input.CardContext) == "" &&
		strings.TrimSpace(input.ExistingScript) == "" &&
		len(diagramBookContexts(input)) == 0 {
		return ChatReply{OK: false, Message: "先告诉我想画什么，或选中书籍/卡片。"}, nil
	}

	system, user := diagramUserMessage(input)
	engine := readSetting(settingEngine, defaultEngine)
	if engine == "acp" {
		config := agentConfig()
		if nativeEngine, ok := nativeEngineForCommand(config.command); ok {
			return nativePrompt(ctx, nativeEngine, config.command, config.cwd, "", input.TurnID, system, user), nil
		}
		return acpPrompt(ctx, config, "diagram-"+input.TurnID, input.TurnID, system, user), nil
	}

	return streamHTTP(ctx, "", input.TurnID, system, user, "", "medium", 4096, false), nil
}
