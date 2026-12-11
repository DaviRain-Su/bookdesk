package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"
)

// 归一化匹配：标点、引号、空白和大小写不该拦住「之前章节里提到过这段话」。
func TestFindNormalizedIgnoresPunctuationAndCase(t *testing.T) {
	quote := "他说：“同一句话出现在这里。”"
	start, end, ok := findNormalized(quote, "同一句话出现在这里")
	if !ok {
		t.Fatalf("Chinese phrase with quotes should match")
	}
	if !strings.Contains(quote[start:end], "同一句话") {
		t.Fatalf("raw offsets point outside the match: %d:%d", start, end)
	}

	line := "“The Man Was Reading.” She closed the book."
	if _, _, ok := findNormalized(line, "the man was reading"); !ok {
		t.Fatalf("English phrase should match across punctuation and case")
	}
	// 中间插了别的话就不算连续出现，按设计不匹配。
	if _, _, ok := findNormalized("“The man,” she said, “was reading.”", "the man was reading"); ok {
		t.Fatalf("interrupted phrase should not match")
	}
	if _, _, ok := findNormalized("同一句话  出现在\n这里", "同一句话出现在这里"); !ok {
		t.Fatalf("extra whitespace should not block the match")
	}

	if _, _, ok := findNormalized("完全无关的内容", "同一句话出现在这里"); ok {
		t.Fatalf("unrelated text should not match")
	}
	if _, _, ok := findNormalized("文本", "……"); ok {
		t.Fatalf("symbol-only needle should not match")
	}
	if _, _, ok := findNormalized("文本", ""); ok {
		t.Fatalf("empty needle should not match")
	}
}

// 选区和书里的标点不一样时（引号、逗号、大小写），之前章节的片段仍能找到。
func TestSelectionContextMatchesWithDifferentPunctuation(t *testing.T) {
	dir := t.TempDir()
	resetTestDB()
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatalf("openDB: %v", err)
	}

	if err := insertBook(Book{
		ID:          "book-norm",
		Title:       "测试书",
		EpubRelPath: "books/book-norm/book.epub",
		ImportedAt:  nowSeconds(),
	}); err != nil {
		t.Fatalf("insertBook: %v", err)
	}
	if err := insertChapters("book-norm", []ChapterRow{
		{SpineIndex: 0, Href: "ch1.xhtml", Text: "他低声说：“同一句话，出现在这里。”"},
		{SpineIndex: 1, Href: "ch2.xhtml", Text: "第二章是读者正在读的这一页。"},
	}); err != nil {
		t.Fatalf("insertChapters: %v", err)
	}

	closed := buildSelectionContext(SelectionAskInput{
		BookID:            "book-norm",
		BookTitle:         "测试书",
		Mode:              "explain",
		Selection:         "同一句话出现在这里",
		VisibleText:       "第二章是读者正在读的这一页。",
		CurrentSpineIndex: 1,
	})
	if !strings.Contains(closed, "第 1 节") {
		t.Fatalf("normalized match failed to find previous chapter: %s", closed)
	}
	if !strings.Contains(closed, "同一句话，出现在这里") {
		t.Fatalf("snippet lost the quoted wording: %s", closed)
	}
}

// 内置 API 的会话记忆：轮数和字数都设上限，清除记忆后为空。
func TestBuiltinHistoryTrimsAndForgets(t *testing.T) {
	key := "test:history"
	builtinForget(key)
	for i := 0; i < 20; i++ {
		builtinRemember(key, fmt.Sprintf("问 %d", i), fmt.Sprintf("答 %d", i))
	}
	turns := builtinSession(key)
	if len(turns) != builtinMaxMessages {
		t.Fatalf("expected %d messages, got %d", builtinMaxMessages, len(turns))
	}
	if turns[0].Content != "问 12" {
		t.Fatalf("expected oldest kept turn to be 问 12, got %q", turns[0].Content)
	}
	if turns[len(turns)-1].Content != "答 19" {
		t.Fatalf("expected newest turn 答 19, got %q", turns[len(turns)-1].Content)
	}

	// 超长的单条内容会被截掉，只留尾部。
	builtinForget(key)
	builtinRemember(key, strings.Repeat("长", builtinTrimChars+1000), "答")
	turns = builtinSession(key)
	if utf8.RuneCountInString(turns[0].Content) != builtinTrimChars {
		t.Fatalf("expected oversized turn trimmed to %d runes, got %d",
			builtinTrimChars, utf8.RuneCountInString(turns[0].Content))
	}

	// 字数上限：塞满之后旧消息被挤出去，最新一轮还在。
	builtinForget(key)
	long := strings.Repeat("字", builtinTrimChars)
	builtinRemember(key, long, "答0")
	builtinRemember(key, long, "答1")
	builtinRemember(key, long, "答2")
	turns = builtinSession(key)
	total := 0
	for _, msg := range turns {
		total += utf8.RuneCountInString(msg.Content)
	}
	if total > builtinMaxChars {
		t.Fatalf("history exceeded char cap: %d > %d", total, builtinMaxChars)
	}
	if turns[len(turns)-1].Content != "答2" {
		t.Fatalf("expected newest turn kept, got %q", turns[len(turns)-1].Content)
	}

	builtinForget(key)
	if turns := builtinSession(key); len(turns) != 0 {
		t.Fatalf("expected empty history after forget, got %d", len(turns))
	}
}

// 内置 API 的流式请求：解析 SSE、报 HTTP 错误、点停止能拿到半截回答。
func TestPostMessagesStreamParsesSSE(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		fmt.Fprint(w, "event: message_start\ndata: {\"type\":\"message_start\"}\n\n")
		fmt.Fprint(w, "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"你好\"}}\n\n")
		fmt.Fprint(w, "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"，世界\"}}\n\n")
		fmt.Fprint(w, "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}\n\n")
		fmt.Fprint(w, "data: {\"type\":\"message_stop\"}\n\n")
	}))
	defer srv.Close()

	reply := postMessagesStream(context.Background(), nil, "turn-sse",
		srv.URL, "key", "model", "system", "low",
		[]anthropicMessage{{Role: "user", Content: "hi"}}, 100)
	if !reply.OK || reply.Text != "你好，世界" {
		t.Fatalf("stream reply wrong: %+v", reply)
	}
}

// 「再详细讲讲」会让内置 API 用更高的 effort 和更大的 max_tokens。
func TestPostMessagesStreamDetailedEffort(t *testing.T) {
	var gotEffort string
	var gotTokens int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			MaxTokens    int64 `json:"max_tokens"`
			OutputConfig struct {
				Effort string `json:"effort"`
			} `json:"output_config"`
		}
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		gotEffort = body.OutputConfig.Effort
		gotTokens = body.MaxTokens
		w.Header().Set("content-type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		fmt.Fprint(w, "data: {\"type\":\"message_stop\"}\n\n")
	}))
	defer srv.Close()

	postMessagesStream(context.Background(), nil, "turn-detail",
		srv.URL, "key", "model", "system", "medium",
		[]anthropicMessage{{Role: "user", Content: "hi"}}, 8000)
	if gotEffort != "medium" || gotTokens != 8000 {
		t.Fatalf("detailed request should carry medium effort and larger budget: effort=%q tokens=%d", gotEffort, gotTokens)
	}
}

func TestPostMessagesStreamReportsHTTPError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		fmt.Fprint(w, `{"type":"error","error":{"type":"authentication_error","message":"bad key"}}`)
	}))
	defer srv.Close()

	reply := postMessagesStream(context.Background(), nil, "turn-401",
		srv.URL, "key", "model", "system", "low",
		[]anthropicMessage{{Role: "user", Content: "hi"}}, 100)
	if reply.OK || !strings.Contains(reply.Message, "bad key") {
		t.Fatalf("HTTP error should surface its message: %+v", reply)
	}
}

func TestPostMessagesStreamStopKeepsPartialText(t *testing.T) {
	first := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		fmt.Fprint(w, "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"开头\"}}\n\n")
		w.(http.Flusher).Flush()
		close(first) // 这时请求一定已经注册了停止信号
		<-r.Context().Done()
	}))
	defer srv.Close()

	type done struct{ reply ChatReply }
	ch := make(chan done, 1)
	go func() {
		ch <- done{postMessagesStream(context.Background(), nil, "turn-stop",
			srv.URL, "key", "model", "system", "low",
			[]anthropicMessage{{Role: "user", Content: "hi"}}, 100)}
	}()
	select {
	case <-first:
	case res := <-ch:
		t.Fatalf("request finished before streaming started: %+v", res.reply)
	}
	builtinCancel("turn-stop")
	reply := (<-ch).reply
	// 取消时可能已读到半截（保留并标注「已停止」），也可能一截都没读到。
	if reply.OK {
		if !strings.Contains(reply.Text, "（已停止）") {
			t.Fatalf("partial text should be marked as stopped: %+v", reply)
		}
	} else if reply.Message != "已停止。" {
		t.Fatalf("cancelled turn should report stopped: %+v", reply)
	}
}

// 划选问 AI 的发送范围：关闭「允许后续章节」时，只能带当前页和之前的章节。
func TestSelectionContextStaysWithinReadRange(t *testing.T) {
	dir := t.TempDir()
	resetTestDB()
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatalf("openDB: %v", err)
	}

	if err := insertBook(Book{
		ID:          "book-ask",
		Title:       "测试书",
		EpubRelPath: "books/book-ask/book.epub",
		ImportedAt:  nowSeconds(),
	}); err != nil {
		t.Fatalf("insertBook: %v", err)
	}
	if err := insertChapters("book-ask", []ChapterRow{
		{SpineIndex: 0, Href: "ch1.xhtml", Text: "第一章里有一句话：同一句话出现在这里。"},
		{SpineIndex: 1, Href: "ch2.xhtml", Text: "第二章是读者正在读的这一页。"},
		{SpineIndex: 2, Href: "ch3.xhtml", Text: "第三章里又出现了同一句话。"},
	}); err != nil {
		t.Fatalf("insertChapters: %v", err)
	}

	base := SelectionAskInput{
		BookID:            "book-ask",
		BookTitle:         "测试书",
		Mode:              "explain",
		Selection:         "同一句话",
		VisibleText:       "第二章是读者正在读的这一页。",
		CurrentSpineIndex: 1,
	}

	closed := buildSelectionContext(base)
	if !strings.Contains(closed, "【读者选中的文字】") || !strings.Contains(closed, "同一句话") {
		t.Fatalf("selection missing from context: %s", closed)
	}
	if !strings.Contains(closed, "第二章是读者正在读的这一页。") {
		t.Fatalf("visible page missing from context: %s", closed)
	}
	if !strings.Contains(closed, "第 1 节") {
		t.Fatalf("previous chapter snippet missing: %s", closed)
	}
	if strings.Contains(closed, "第 3 节") {
		t.Fatalf("allowFuture=false leaked a later chapter: %s", closed)
	}

	open := base
	open.AllowFuture = true
	future := buildSelectionContext(open)
	if !strings.Contains(future, "第 3 节") {
		t.Fatalf("allowFuture=true should include later chapters: %s", future)
	}
}

func TestSelectionSystemPromptPerMode(t *testing.T) {
	explain := selectionSystemPrompt("explain", "论语", false)
	if !strings.Contains(explain, "解释") || !strings.Contains(explain, "不超过 200 字") {
		t.Fatalf("explain prompt missing instruction: %s", explain)
	}
	if !strings.Contains(explain, "不得透露") || !strings.Contains(explain, "先验知识") {
		t.Fatalf("explain prompt missing spoiler guard: %s", explain)
	}
	translate := selectionSystemPrompt("translate", "论语", false)
	if !strings.Contains(translate, "翻译") {
		t.Fatalf("translate prompt missing instruction: %s", translate)
	}
	ask := selectionSystemPrompt("ask", "论语", false)
	if !strings.Contains(ask, "《论语》") {
		t.Fatalf("ask prompt missing book title: %s", ask)
	}
}

// 「再详细讲讲」：不再限二百字，翻译没有详细版。
func TestSelectionSystemPromptDetailed(t *testing.T) {
	explain := selectionSystemPrompt("explain", "论语", true)
	if strings.Contains(explain, "不超过 200 字") || !strings.Contains(explain, "长度不限") {
		t.Fatalf("detailed explain should drop the length cap: %s", explain)
	}
	ask := selectionSystemPrompt("ask", "论语", true)
	if strings.Contains(ask, "不超过 200 字") || !strings.Contains(ask, "长度不限") {
		t.Fatalf("detailed ask should drop the length cap: %s", ask)
	}
	if translate := selectionSystemPrompt("translate", "论语", true); !strings.Contains(translate, "翻译") || !strings.Contains(translate, "不得透露") {
		t.Fatalf("detailed translate should keep the translation prompt and the spoiler guard: %s", translate)
	}
}

func TestReadThroughPageStopsBeforeLaterText(t *testing.T) {
	const marker = "SECRET_ENDING_TOKEN_7f3a9c"
	chapter := "本章开头已经读过。当前页可见的文字在这里。" + marker + "后文。"
	got, ok := readThroughPage(chapter, "当前页可见的文字在这里。", maxGuardedBytes)
	if !ok {
		t.Fatal("expected to locate the visible page")
	}
	if !strings.Contains(got, "本章开头已经读过") {
		t.Fatalf("earlier chapter text missing: %s", got)
	}
	if strings.Contains(got, marker) {
		t.Fatalf("later text leaked into the guarded prefix: %s", got)
	}
}

func TestReadThroughPageIgnoresPunctuationAndStops(t *testing.T) {
	const marker = "SECRET_ENDING_TOKEN_7f3a9c"
	chapter := "开头。他说：「当前页可见的文字，在这里。」" + marker
	got, ok := readThroughPage(chapter, "当前页可见的文字在这里", maxGuardedBytes)
	if !ok {
		t.Fatal("punctuation differences should still locate the page")
	}
	if strings.Contains(got, marker) {
		t.Fatalf("punctuation-tolerant match leaked later text: %s", got)
	}
	if !strings.Contains(got, "开头") {
		t.Fatalf("missing text before the page: %s", got)
	}
}

func TestReadThroughPageUnknownVisibleDoesNotSendChapter(t *testing.T) {
	_, ok := readThroughPage("整章都是后文 SECRET_ENDING_TOKEN_7f3a9c", "这一页上的另一句话", maxGuardedBytes)
	if ok {
		t.Fatal("an unlocated page must not return the rest of the chapter")
	}
}

func TestReadThroughPageCapsWithoutPassingThePage(t *testing.T) {
	const marker = "SECRET_ENDING_TOKEN_7f3a9c"
	chapter := strings.Repeat("甲", 5000) + "页尾可见。" + marker
	got, ok := readThroughPage(chapter, "页尾可见。", maxGuardedBytes)
	if !ok {
		t.Fatal("expected to locate the page")
	}
	if strings.Contains(got, marker) {
		t.Fatal("byte cap crossed the page end")
	}
	if !strings.Contains(got, "页尾可见") {
		t.Fatalf("cap dropped the visible page: %s", got)
	}
	if len(got) > maxGuardedBytes {
		t.Fatalf("guarded prefix longer than the cap: %d", len(got))
	}
}

// 泄密探针：阅读位置之后埋一个标记，默认请求体里不能出现它。
// 同一章后半和更后的 spine 都要挡住；本章开头到当前页的文字要在。
func TestLeakProbeMarkerAbsentFromRequest(t *testing.T) {
	const (
		laterInChapter = "SECRET_ENDING_TOKEN_7f3a9c"
		laterChapter   = "LATER_CHAPTER_TOKEN_b21e"
	)
	dir := t.TempDir()
	resetTestDB()
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatalf("openDB: %v", err)
	}

	if err := insertBook(Book{
		ID:          "book-leak",
		Title:       "防剧透测试",
		EpubRelPath: "books/book-leak/book.epub",
		ImportedAt:  nowSeconds(),
	}); err != nil {
		t.Fatalf("insertBook: %v", err)
	}
	if err := insertChapters("book-leak", []ChapterRow{
		{SpineIndex: 0, Href: "ch1.xhtml", Text: "第一章开头。同一句话在前面出现过。"},
		{SpineIndex: 1, Href: "ch2.xhtml", Text: "本章开头已经读过的背景。当前页可见的文字在这里。" + laterInChapter + "这是本章后文。"},
		{SpineIndex: 2, Href: "ch3.xhtml", Text: "第三章 " + laterChapter + " 结局。"},
	}); err != nil {
		t.Fatalf("insertChapters: %v", err)
	}

	var body []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ = io.ReadAll(r.Body)
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"解释\"}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()

	if err := setSetting(settingEngine, engineOpenAI); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(settingOpenAIBase, srv.URL+"/v1"); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(settingOpenAIModel, "leak-model"); err != nil {
		t.Fatal(err)
	}
	prevKey := openAICompatKeyReader
	openAICompatKeyReader = func() *string { return nil }
	defer func() { openAICompatKeyReader = prevKey }()

	reply, err := (Ai{}).Ask(context.Background(), SelectionAskInput{
		BookID:            "book-leak",
		BookTitle:         "防剧透测试",
		Mode:              "explain",
		Selection:         "当前页可见的文字",
		VisibleText:       "当前页可见的文字在这里。",
		CurrentSpineIndex: 1,
		AllowFuture:       false,
		TurnID:            "turn-leak",
		SessionKey:        "leak-session",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !reply.OK {
		t.Fatalf("ask failed before the probe could read the payload: %+v", reply)
	}
	payload := string(body)
	if payload == "" {
		t.Fatal("provider sent no request body")
	}
	if strings.Contains(payload, laterInChapter) {
		t.Fatalf("request payload leaked text after the page: %s", payload)
	}
	if strings.Contains(payload, laterChapter) {
		t.Fatalf("request payload leaked a later chapter: %s", payload)
	}
	if !strings.Contains(payload, "本章开头已经读过的背景") {
		t.Fatalf("request payload dropped text before the page: %s", payload)
	}
	if !strings.Contains(payload, "当前页可见的文字") {
		t.Fatalf("request payload dropped the visible page: %s", payload)
	}
	if !strings.Contains(payload, "不得透露") {
		t.Fatalf("request payload missing the spoiler instruction: %s", payload)
	}
}

func TestBuiltinEngineDoesNotCallOpenAI(t *testing.T) {
	dir := t.TempDir()
	resetTestDB()
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatalf("openDB: %v", err)
	}
	if err := setSetting(settingEngine, "builtin"); err != nil {
		t.Fatal(err)
	}
	called := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	if err := setSetting(settingBaseURL, srv.URL); err != nil {
		t.Fatal(err)
	}
	reply := streamHTTP(context.Background(), "", "turn-builtin", "sys", "hi", "", "low", 100, false)
	if called {
		t.Fatal("builtin engine without an API key must not call the network")
	}
	if reply.OK || !strings.Contains(reply.Message, "API Key") {
		t.Fatalf("expected the Anthropic missing-key reply, got %+v", reply)
	}
}

func TestWholeChapterVisibleTextDoesNotSendTheEnding(t *testing.T) {
	const marker = "MARKER_CHAPTER_END_凶手其实是管家"
	opening := strings.Repeat("甲", 400) + "页首普通内容。"
	chapter := opening + strings.Repeat("乙", 2000) + marker
	got, ok := readThroughPage(chapter, chapter, maxGuardedBytes)
	if !ok {
		t.Fatal("expected a guarded prefix from the start of the chapter")
	}
	if strings.Contains(got, marker) {
		t.Fatalf("whole-chapter visible text anchored at the ending: %q", got[len(got)-40:])
	}
	if !strings.Contains(got, "甲") {
		t.Fatalf("lost the chapter opening: %q", got)
	}
	excerpt := visiblePageExcerpt(chapter)
	if strings.Contains(excerpt, marker) {
		t.Fatalf("visible page excerpt kept the ending: len=%d", len(excerpt))
	}
	if len(excerpt) > maxTrustedPageBytes {
		t.Fatalf("visible excerpt longer than one page: %d", len(excerpt))
	}
}

func TestReadThroughPageDoesNotIncludeTheNextRune(t *testing.T) {
	got, ok := readThroughPage("可见页到此。密MARKER", "可见页到此。", maxGuardedBytes)
	if !ok || !strings.Contains(got, "可见页到此。") || strings.Contains(got, "密") || strings.Contains(got, "MARKER") {
		t.Fatalf("next rune leaked: ok=%v %q", ok, got)
	}
}

func TestReadThroughPageTailOutsideTheWindowDoesNotReachChapterEnd(t *testing.T) {
	const marker = "SECRET_FAR_TAIL"
	head := strings.Repeat("页", 40)
	tail := strings.Repeat("尾", 40)
	chapter := head + strings.Repeat("中", 4000) + marker + tail
	visible := head + "省略" + tail
	got, ok := readThroughPage(chapter, visible, maxGuardedBytes)
	if !ok {
		t.Fatal("expected the page-start anchor")
	}
	if strings.Contains(got, marker) || strings.Contains(got, tail) {
		t.Fatalf("page-end search reached the chapter ending: %q", got)
	}
	if !strings.Contains(got, head) {
		t.Fatalf("lost the page start: %q", got)
	}
}

func TestExplainFollowUpKeepsTheQuestion(t *testing.T) {
	_, follow := selectionUserMessage(SelectionAskInput{
		Mode: "explain", BookTitle: "书", Selection: "一句", Question: "FOLLOWUPQ_读者的追问",
		VisibleText: "一句",
	})
	if !strings.Contains(follow, "FOLLOWUPQ_读者的追问") || strings.Contains(follow, "请解释这段文字。") {
		t.Fatalf("follow-up was replaced by the fixed explain prompt: %s", follow)
	}
	_, first := selectionUserMessage(SelectionAskInput{
		Mode: "explain", BookTitle: "书", Selection: "一句", Question: "解释这段文字",
		VisibleText: "一句",
	})
	if !strings.Contains(first, "请解释这段文字。") {
		t.Fatalf("first explain lost its prompt: %s", first)
	}
}

func TestSessionHistoryDoesNotReplayFutureContext(t *testing.T) {
	const marker = "FUTURE_CHAPTER_MARKER_b21e"
	dir := t.TempDir()
	resetTestDB()
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatalf("openDB: %v", err)
	}
	if err := insertBook(Book{
		ID: "book-hist", Title: "书", EpubRelPath: "books/book-hist/book.epub", ImportedAt: nowSeconds(),
	}); err != nil {
		t.Fatal(err)
	}
	if err := insertChapters("book-hist", []ChapterRow{
		{SpineIndex: 0, Href: "c1.xhtml", Text: "第一章没有标记。"},
		{SpineIndex: 1, Href: "c2.xhtml", Text: "当前页可见的文字。"},
		{SpineIndex: 2, Href: "c3.xhtml", Text: "选区原句在这里" + marker},
	}); err != nil {
		t.Fatal(err)
	}
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(raw))
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"第%d答\"}}]}\n\n", len(bodies))
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()
	if err := setSetting(settingEngine, engineOpenAI); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(settingOpenAIBase, srv.URL+"/v1"); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(settingOpenAIModel, "hist-model"); err != nil {
		t.Fatal(err)
	}
	prev := openAICompatKeyReader
	openAICompatKeyReader = func() *string { return nil }
	defer func() { openAICompatKeyReader = prev }()
	session := "hist-same-selection"
	builtinForget(session)
	base := SelectionAskInput{
		BookID: "book-hist", BookTitle: "书", Mode: "explain",
		Selection: "选区原句在这里", VisibleText: "当前页可见的文字。",
		CurrentSpineIndex: 1, TurnID: "turn-hist-1", SessionKey: session,
		AllowFuture: true,
	}
	first, err := (Ai{}).Ask(context.Background(), base)
	if err != nil || !first.OK {
		t.Fatalf("first ask: %v %+v", err, first)
	}
	if len(bodies) == 0 || !strings.Contains(bodies[0], marker) {
		t.Fatalf("allow-future request should include the later marker: %v", bodies)
	}
	base.AllowFuture = false
	base.TurnID = "turn-hist-2"
	second, err := (Ai{}).Ask(context.Background(), base)
	if err != nil || !second.OK {
		t.Fatalf("second ask: %v %+v", err, second)
	}
	if len(bodies) < 2 {
		t.Fatal("second request was not sent")
	}
	if strings.Contains(bodies[1], marker) {
		t.Fatalf("session history replayed later text: %s", bodies[1])
	}
	if strings.Contains(bodies[1], "第1答") {
		t.Fatalf("turning off later chapters kept the previous answer: %s", bodies[1])
	}
}

func TestLargePageIsNotCutByTheByteCap(t *testing.T) {
	page := strings.Repeat("字", 1080)
	if len(page) < 3000 {
		t.Fatalf("fixture is not a large page: %d", len(page))
	}
	if got := pageNeedle(page); got != page {
		t.Fatalf("large page was cut: %d vs %d", len(got), len(page))
	}
}

func TestChapterSizedVisibleTextStopsAtParagraphs(t *testing.T) {
	parts := make([]string, 20)
	for i := range parts {
		parts[i] = fmt.Sprintf("第%d段普通内容。", i+1)
	}
	parts[6] += strings.Repeat("甲", 2500)
	visible := strings.Join(parts, "\n")
	if len(visible) <= maxTrustedPageBytes {
		t.Fatalf("fixture is not chapter-sized: %d", len(visible))
	}
	excerpt := pageNeedle(visible)
	if strings.Contains(excerpt, "第7段") || strings.Contains(excerpt, "第10段") {
		t.Fatalf("chapter payload passed paragraph 6: %s", excerpt)
	}
	if !strings.Contains(excerpt, "第1段") || !strings.Contains(excerpt, "第6段") {
		t.Fatalf("lost the opening paragraphs: %s", excerpt)
	}
}

func TestChatMemoryOmitsPageContext(t *testing.T) {
	const marker = "SECRET_CONTEXT_MARKER"
	dir := t.TempDir()
	resetTestDB()
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatal(err)
	}
	if err := insertBook(Book{
		ID: "book-chat", Title: "书", EpubRelPath: "books/book-chat/book.epub", ImportedAt: nowSeconds(),
	}); err != nil {
		t.Fatal(err)
	}
	if err := insertChapters("book-chat", []ChapterRow{
		{SpineIndex: 0, Href: "c.xhtml", Text: "当前页普通文字。SECRET_CONTEXT_MARKER后面。"},
	}); err != nil {
		t.Fatal(err)
	}
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(raw))
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"第%d答\"}}]}\n\n", len(bodies))
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()
	if err := setSetting(settingEngine, engineOpenAI); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(settingOpenAIBase, srv.URL+"/v1"); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(settingOpenAIModel, "chat-model"); err != nil {
		t.Fatal(err)
	}
	prev := openAICompatKeyReader
	openAICompatKeyReader = func() *string { return nil }
	defer func() { openAICompatKeyReader = prev }()
	base := ChatInput{
		BookID: "book-chat", BookTitle: "书", CharacterName: "甲",
		Question: "你是谁", VisibleText: "当前页普通文字。" + marker,
		CurrentSpineIndex: 0, TurnID: "turn-chat-1", SessionKey: "chat:book-chat:甲",
	}
	first, err := (Ai{}).Chat(context.Background(), base)
	if err != nil || !first.OK {
		t.Fatalf("first chat: %v %+v", err, first)
	}
	base.VisibleText = "当前页普通文字。"
	base.TurnID = "turn-chat-2"
	base.Question = "再说一次"
	second, err := (Ai{}).Chat(context.Background(), base)
	if err != nil || !second.OK {
		t.Fatalf("second chat: %v %+v", err, second)
	}
	if len(bodies) < 2 || strings.Contains(bodies[1], marker) {
		t.Fatalf("chat memory replayed page context: %v", bodies)
	}
	if !strings.Contains(bodies[1], "第1答") {
		t.Fatalf("chat follow-up lost the previous answer: %s", bodies[1])
	}
}

func TestBindReadingSessionForgetsAgentMemory(t *testing.T) {
	dir := t.TempDir()
	resetTestDB()
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatal(err)
	}
	agent := &acpAgent{sessions: map[string]string{}, command: "fake-agent"}
	acpKillMu.Lock()
	prevAgent := acpCurrent
	acpCurrent = agent
	acpKillMu.Unlock()
	defer func() {
		acpKillMu.Lock()
		acpCurrent = prevAgent
		acpKillMu.Unlock()
	}()
	base := "chat:book:alice"
	readingSessionMu.Lock()
	delete(lastScopedSession, base)
	readingSessionMu.Unlock()
	future := scopedReadingKey(base, 3, true)
	agent.sessions[future] = "agent-session"
	builtinRemember(future, "问", "SPOILER_ANSWER")
	if err := setSetting(settingPiPrefix+"\x1f"+future, "pi-session"); err != nil {
		t.Fatal(err)
	}
	if got := bindReadingSession(base, "", 3, true, ""); got != future {
		t.Fatalf("future key = %q", got)
	}
	here := bindReadingSession(base, "", 3, false, "")
	if here == future {
		t.Fatal("turning off later chapters kept the same agent session")
	}
	if cachedSession(agent, future) != "" {
		t.Fatal("ACP session was not forgotten")
	}
	if len(builtinSession(future)) != 0 {
		t.Fatal("builtin answer was not forgotten")
	}
	if storedSessionID(nativePi, future) != "" {
		t.Fatal("native session was not forgotten")
	}
}

func TestScopedReadingKeyIncludesChapter(t *testing.T) {
	if scopedReadingKey("same-base", 0, false) == scopedReadingKey("same-base", 2, false) {
		t.Fatal("backend session key ignored the chapter")
	}
}

func TestChatAcrossChaptersDoesNotShareMemory(t *testing.T) {
	bodies := openChatFixture(t, "book-ch", []ChapterRow{
		{SpineIndex: 0, Href: "c0.xhtml", Text: "第一章开头。"},
		{SpineIndex: 2, Href: "c2.xhtml", Text: "第三章开头。"},
	})
	base := ChatInput{
		BookID: "book-ch", BookTitle: "书", CharacterName: "甲",
		Question: "你是谁", VisibleText: "第一章开头。",
		CurrentSpineIndex: 0, TurnID: "turn-ch-1", SessionKey: "chat:book-ch:甲",
	}
	if reply, err := (Ai{}).Chat(context.Background(), base); err != nil || !reply.OK {
		t.Fatalf("first chat: %v %+v", err, reply)
	}
	base.CurrentSpineIndex = 2
	base.VisibleText = "第三章开头。"
	base.TurnID = "turn-ch-2"
	base.Question = "再说一次"
	if reply, err := (Ai{}).Chat(context.Background(), base); err != nil || !reply.OK {
		t.Fatalf("second chat: %v %+v", err, reply)
	}
	if len(*bodies) < 2 || strings.Contains((*bodies)[1], "第1答") {
		t.Fatalf("another chapter reused the previous answer: %v", *bodies)
	}
}

func TestSameChapterPageBackForgetsLaterMemory(t *testing.T) {
	early := "第一页开头普通句子。"
	late := "LATEINCH2这一页在后面。"
	chapter := early + strings.Repeat("间", 120) + late
	bodies := openChatFixture(t, "book-page", []ChapterRow{
		{SpineIndex: 0, Href: "c.xhtml", Text: chapter},
	})
	base := ChatInput{
		BookID: "book-page", BookTitle: "书", CharacterName: "甲",
		Question: "你是谁", VisibleText: late,
		CurrentSpineIndex: 0, TurnID: "turn-page-1", SessionKey: "chat:book-page:甲",
	}
	if reply, err := (Ai{}).Chat(context.Background(), base); err != nil || !reply.OK {
		t.Fatalf("late page: %v %+v", err, reply)
	}
	base.VisibleText = early
	base.TurnID = "turn-page-2"
	base.Question = "回到前面"
	if reply, err := (Ai{}).Chat(context.Background(), base); err != nil || !reply.OK {
		t.Fatalf("early page: %v %+v", err, reply)
	}
	if len(*bodies) < 2 || strings.Contains((*bodies)[1], "第1答") || strings.Contains((*bodies)[1], "LATEINCH2") {
		t.Fatalf("paging back reused the later page: %v", *bodies)
	}
}

func TestRestartDropsASessionPastTheCurrentPage(t *testing.T) {
	early := "第一页开头普通句子。"
	late := "LATEINCH2这一页在后面。"
	dir := t.TempDir()
	resetTestDB()
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatal(err)
	}
	if err := insertBook(Book{
		ID: "book-restart", Title: "书", EpubRelPath: "books/book-restart/book.epub", ImportedAt: nowSeconds(),
	}); err != nil {
		t.Fatal(err)
	}
	if err := insertChapters("book-restart", []ChapterRow{
		{SpineIndex: 0, Href: "c.xhtml", Text: early + strings.Repeat("间", 120) + late},
	}); err != nil {
		t.Fatal(err)
	}
	agent := &acpAgent{sessions: map[string]string{}, command: "fake-agent"}
	acpKillMu.Lock()
	prevAgent := acpCurrent
	acpCurrent = agent
	acpKillMu.Unlock()
	defer func() {
		acpKillMu.Lock()
		acpCurrent = prevAgent
		acpKillMu.Unlock()
	}()
	base := "ask:book-restart:0:here:abc"
	readingSessionMu.Lock()
	delete(lastScopedSession, base)
	readingSessionMu.Unlock()
	scoped := bindReadingSession(base, "book-restart", 0, false, late)
	agent.sessions[scoped] = "late-session"
	if err := setSetting(settingPiPrefix+"\x1f"+scoped, "pi-late"); err != nil {
		t.Fatal(err)
	}
	readingSessionMu.Lock()
	delete(lastScopedSession, base)
	readingSessionMu.Unlock()
	if got := bindReadingSession(base, "book-restart", 0, false, early); got != scoped {
		t.Fatalf("page back changed the chapter key: %q", got)
	}
	if cachedSession(agent, scoped) != "" || storedSessionID(nativePi, scoped) != "" {
		t.Fatal("restart loaded a session from a later page")
	}
}

func openChatFixture(t *testing.T, bookID string, chapters []ChapterRow) *[]string {
	t.Helper()
	dir := t.TempDir()
	resetTestDB()
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatal(err)
	}
	if err := insertBook(Book{
		ID: bookID, Title: "书", EpubRelPath: "books/" + bookID + "/book.epub", ImportedAt: nowSeconds(),
	}); err != nil {
		t.Fatal(err)
	}
	if err := insertChapters(bookID, chapters); err != nil {
		t.Fatal(err)
	}
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(raw))
		w.Header().Set("content-type", "text/event-stream")
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"第%d答\"}}]}\n\n", len(bodies))
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(srv.Close)
	if err := setSetting(settingEngine, engineOpenAI); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(settingOpenAIBase, srv.URL+"/v1"); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(settingOpenAIModel, "chat-model"); err != nil {
		t.Fatal(err)
	}
	prev := openAICompatKeyReader
	openAICompatKeyReader = func() *string { return nil }
	t.Cleanup(func() { openAICompatKeyReader = prev })
	return &bodies
}

func TestSingleLineVisiblePageIsNotCutIntoSentences(t *testing.T) {
	var b strings.Builder
	for i := 1; i <= 20; i++ {
		if i > 1 {
			b.WriteByte(' ')
		}
		fmt.Fprintf(&b, "第%d句是这一页能看见的普通内容。", i)
	}
	b.WriteString(" PAGEENDMARK")
	visible := b.String()
	if strings.Contains(visible, "\n") {
		t.Fatal("fixture has a newline")
	}
	if len(visible) > maxTrustedPageBytes {
		t.Fatalf("fixture is longer than one page: %d", len(visible))
	}
	got := pageNeedle(visible)
	if !strings.Contains(got, "第14句") || !strings.Contains(got, "第20句") || !strings.Contains(got, "PAGEENDMARK") {
		t.Fatalf("single-line page was truncated to %d bytes: %q", len(got), got)
	}
}

func TestManyShortParagraphsAreNotTrustedAsOnePage(t *testing.T) {
	parts := make([]string, 40)
	for i := range parts {
		parts[i] = fmt.Sprintf("第%d段。", i+1)
	}
	visible := strings.Join(parts, "\n")
	if len(visible) > maxTrustedPageBytes {
		t.Fatalf("fixture should stay under the byte cap: %d", len(visible))
	}
	excerpt := pageNeedle(visible)
	if strings.Contains(excerpt, "第7段") || strings.Contains(excerpt, "第41段") {
		t.Fatalf("short chapter was trusted whole: %s", excerpt)
	}
	if !strings.Contains(excerpt, "第1段") || !strings.Contains(excerpt, "第6段") {
		t.Fatalf("lost the first page of paragraphs: %s", excerpt)
	}
}

func TestLocateVisibleAcceptsConvertedHanAndHeadFallback(t *testing.T) {
	page := "页首锚点一二三四五六七八九十甲乙丙丁戊己庚辛壬癸"
	if utf8.RuneCountInString(page) < 24 {
		t.Fatalf("page head is shorter than the fallback: %d", utf8.RuneCountInString(page))
	}
	chapter := "第一页开头是书。" + page + strings.Repeat("中", 30) + "LATEINCH2后页。"
	start, ok := locateVisible(chapter, "第一页开头是書。")
	if !ok || start != 0 {
		t.Fatalf("traditional page did not locate in the simplified chapter: %d %v", start, ok)
	}
	traditionalChapter := "第一页开头是書。后面还有正文。"
	simplifiedPage, simplifiedOK := locateVisible(traditionalChapter, "第一页开头是书。")
	if !simplifiedOK || simplifiedPage != 0 {
		t.Fatalf("simplified page did not locate in the traditional chapter: %d %v", simplifiedPage, simplifiedOK)
	}
	head := firstRunes(page, 24)
	got, ok := locateVisible(chapter, head+"不在章节里的尾巴")
	if !ok {
		t.Fatal("24 rune head should still locate the page")
	}
	full, fullOK := locateVisible(chapter, page)
	if !fullOK || got != full {
		t.Fatalf("head fallback moved the page: head=%d full=%d ok=%v", got, full, fullOK)
	}
}

func TestSamePositionKeepsTheSession(t *testing.T) {
	dir := openReadingBook(t, "book-same", "第一页开头普通句子。"+strings.Repeat("中", 40)+"LATEINCH2后页。")
	_ = dir
	base := "chat:book-same:甲"
	clearReadingBase(base)
	page := "第一页开头普通句子。"
	scoped := bindReadingSession(base, "book-same", 0, false, page)
	builtinRemember(scoped, "问", "第1答")
	if got := bindReadingSession(base, "book-same", 0, false, page); got != scoped {
		t.Fatalf("same page changed the key: %q", got)
	}
	if len(builtinSession(scoped)) == 0 {
		t.Fatal("asking again at the same position cleared the session")
	}
}

func TestPageBackThenForwardKeepsTheNewSession(t *testing.T) {
	early := "第一页开头普通句子。"
	mid := "中间这一页普通内容。"
	late := "LATEINCH2这一页在后面。"
	openReadingBook(t, "book-forward", early+strings.Repeat("中", 40)+mid+strings.Repeat("间", 40)+late)
	base := "chat:book-forward:甲"
	clearReadingBase(base)
	scoped := bindReadingSession(base, "book-forward", 0, false, late)
	if got := bindReadingSession(base, "book-forward", 0, false, early); got != scoped {
		t.Fatalf("page back changed the key: %q", got)
	}
	builtinRemember(scoped, "问", "EARLYANS")
	if got := bindReadingSession(base, "book-forward", 0, false, mid); got != scoped {
		t.Fatalf("moving forward changed the key: %q", got)
	}
	if len(builtinSession(scoped)) == 0 {
		t.Fatal("moving forward after a page back cleared the new session")
	}
}

func TestHeadFallbackKeepsTheSession(t *testing.T) {
	page := "页首锚点一二三四五六七八九十甲乙丙丁戊己庚辛壬癸后面还有正文。"
	openReadingBook(t, "book-head", page+strings.Repeat("中", 20))
	base := "chat:book-head:甲"
	clearReadingBase(base)
	scoped := bindReadingSession(base, "book-head", 0, false, page)
	builtinRemember(scoped, "问", "HEADANS")
	head := firstRunes(page, 24)
	if got := bindReadingSession(base, "book-head", 0, false, head+"不在章节里的尾巴"); got != scoped {
		t.Fatalf("head fallback changed the key: %q", got)
	}
	if len(builtinSession(scoped)) == 0 {
		t.Fatal("a page whose tail does not match was treated as unknown and cleared")
	}
}

func TestUnlocatableOrBrokenFurthestForgetsTheSession(t *testing.T) {
	early := "第一页开头是书。"
	late := "LATEINCH2后页是书。"
	openReadingBook(t, "book-han", early+strings.Repeat("中", 40)+late)
	agent := &acpAgent{sessions: map[string]string{}, command: "fake-agent"}
	acpKillMu.Lock()
	prevAgent := acpCurrent
	acpCurrent = agent
	acpKillMu.Unlock()
	t.Cleanup(func() {
		acpKillMu.Lock()
		acpCurrent = prevAgent
		acpKillMu.Unlock()
	})
	base := "ask:book-han:0:here:abc"
	clearReadingBase(base)
	scoped := bindReadingSession(base, "book-han", 0, false, late)
	builtinRemember(scoped, "问", "SAMEANS")
	if got := bindReadingSession(base, "book-han", 0, false, "LATEINCH2后页是書。"); got != scoped || len(builtinSession(scoped)) == 0 {
		t.Fatal("converted text of the same page cleared the session")
	}
	plantSession(t, agent, scoped)
	if got := bindReadingSession(base, "book-han", 0, false, "第一页开头是書。"); got != scoped {
		t.Fatalf("converted page changed the key: %q", got)
	}
	if sessionStillPlanted(agent, scoped) {
		t.Fatal("converted earlier page resumed the later session")
	}

	clearReadingBase(base)
	scoped = bindReadingSession(base, "book-han", 0, false, late)
	plantSession(t, agent, scoped)
	if err := setSetting(settingReadFurthest+"\x1f"+scoped, "abc"); err != nil {
		t.Fatal(err)
	}
	clearReadingBase(base)
	bindReadingSession(base, "book-han", 0, false, early)
	if sessionStillPlanted(agent, scoped) {
		t.Fatal("corrupt furthest record resumed the session")
	}

	clearReadingBase(base)
	scoped = bindReadingSession(base, "book-han", 0, false, late)
	plantSession(t, agent, scoped)
	if err := deleteSetting(settingReadFurthest + "\x1f" + scoped); err != nil {
		t.Fatal(err)
	}
	clearReadingBase(base)
	bindReadingSession(base, "book-han", 0, false, early)
	if sessionStillPlanted(agent, scoped) {
		t.Fatal("missing furthest record resumed the session")
	}

	clearReadingBase(base)
	scoped = bindReadingSession(base, "book-han", 0, false, late)
	plantSession(t, agent, scoped)
	clearReadingBase(base)
	bindReadingSession(base, "book-han", 0, false, "")
	if sessionStillPlanted(agent, scoped) {
		t.Fatal("empty visible text resumed the session")
	}
}

func TestReadingSessionFurthestIsLocked(t *testing.T) {
	openReadingBook(t, "book-lock", "第一页开头普通句子。")
	base := "chat:book-lock:甲"
	clearReadingBase(base)
	entered := make(chan struct{})
	release := make(chan struct{})
	var calls atomic.Int32
	secondEntered := make(chan struct{})
	readingSessionHook = func() {
		if calls.Add(1) == 1 {
			close(entered)
			<-release
			return
		}
		close(secondEntered)
	}
	t.Cleanup(func() { readingSessionHook = nil })
	doneA := make(chan struct{})
	go func() {
		bindReadingSession(base, "book-lock", 0, false, "第一页开头普通句子。")
		close(doneA)
	}()
	<-entered
	go func() {
		bindReadingSession(base, "book-lock", 0, false, "第一页开头普通句子。")
	}()
	select {
	case <-secondEntered:
		t.Fatal("second request entered the session update without the lock")
	case <-time.After(80 * time.Millisecond):
	}
	close(release)
	select {
	case <-secondEntered:
	case <-time.After(2 * time.Second):
		t.Fatal("second request did not enter after the lock was released")
	}
	<-doneA
}

func TestFailClosedSeesStoredSessions(t *testing.T) {
	openReadingBook(t, "book-fc", "第一页开头普通句子。"+strings.Repeat("中", 20))
	base := "ask:book-fc:0:here:x"
	clearReadingBase(base)
	scoped := bindReadingSession(base, "book-fc", 0, false, "第一页开头普通句子。")
	page := "第一页开头普通句子。"

	builtinForget(scoped)
	if err := deleteSetting(settingReadFurthest + "\x1f" + scoped); err != nil {
		t.Fatal(err)
	}
	builtinRemember(scoped, "问", "ONLYMEM")
	clearReadingBase(base)
	bindReadingSession(base, "book-fc", 0, false, page)
	if len(builtinSession(scoped)) != 0 {
		t.Fatal("missing furthest record left the in-memory chat")
	}

	if err := deleteSetting(settingReadFurthest + "\x1f" + scoped); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(settingPiPrefix+"\x1f"+scoped, "pi-only"); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(settingCodexPrefix+"\x1f"+scoped, "codex-only"); err != nil {
		t.Fatal(err)
	}
	clearReadingBase(base)
	bindReadingSession(base, "book-fc", 0, false, "")
	if storedSessionID(nativePi, scoped) != "" || storedSessionID(nativeCodex, scoped) != "" {
		t.Fatal("empty page left the stored Pi or Codex session")
	}

	if err := setSetting(acpSessionSettingKey("fake-agent", scoped), "acp-only"); err != nil {
		t.Fatal(err)
	}
	clearReadingBase(base)
	bindReadingSession(base, "book-fc", 0, false, "")
	if storedACPSession("fake-agent", scoped) != "" {
		t.Fatal("empty page left the stored ACP session")
	}
}

func TestFurthestReadStaysLocked(t *testing.T) {
	openReadingBook(t, "book-lock2", "第一页开头普通句子。")
	base := "chat:book-lock2:甲"
	clearReadingBase(base)
	first := make(chan struct{})
	release := make(chan struct{})
	second := make(chan struct{})
	var n atomic.Int32
	afterFurthestRead = func() {
		if n.Add(1) == 1 {
			close(first)
			<-release
			return
		}
		close(second)
	}
	t.Cleanup(func() { afterFurthestRead = nil })
	go func() {
		bindReadingSession(base, "book-lock2", 0, false, "第一页开头普通句子。")
	}()
	<-first
	go func() {
		bindReadingSession(base, "book-lock2", 0, false, "第一页开头普通句子。")
	}()
	select {
	case <-second:
		t.Fatal("second furthest read ran while the first still held the lock")
	case <-time.After(80 * time.Millisecond):
	}
	close(release)
	select {
	case <-second:
	case <-time.After(2 * time.Second):
		t.Fatal("second furthest read did not run after the lock was released")
	}
}

func openReadingBook(t *testing.T, bookID, chapter string) string {
	t.Helper()
	dir := t.TempDir()
	resetTestDB()
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatal(err)
	}
	if err := insertBook(Book{
		ID: bookID, Title: "书", EpubRelPath: "books/" + bookID + "/book.epub", ImportedAt: nowSeconds(),
	}); err != nil {
		t.Fatal(err)
	}
	if err := insertChapters(bookID, []ChapterRow{{SpineIndex: 0, Href: "c.xhtml", Text: chapter}}); err != nil {
		t.Fatal(err)
	}
	return dir
}

func clearReadingBase(base string) {
	readingSessionMu.Lock()
	delete(lastScopedSession, base)
	readingSessionMu.Unlock()
}

func plantSession(t *testing.T, agent *acpAgent, scoped string) {
	t.Helper()
	agent.sessions[scoped] = "late-session"
	builtinRemember(scoped, "问", "LATEANS")
	if err := setSetting(settingPiPrefix+"\x1f"+scoped, "pi-late"); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(settingCodexPrefix+"\x1f"+scoped, "codex-late"); err != nil {
		t.Fatal(err)
	}
}

func sessionStillPlanted(agent *acpAgent, scoped string) bool {
	return cachedSession(agent, scoped) != "" || len(builtinSession(scoped)) > 0 || storedSessionID(nativePi, scoped) != "" || storedSessionID(nativeCodex, scoped) != ""
}

func TestDiagramPromptRespectsSpoilerGuard(t *testing.T) {
	openReadingBook(t, "book-diag", "第一章开头发生了约定。这是当前页的句子。后面藏着不能剧透的终极结局。")
	if err := insertChapters("book-diag", []ChapterRow{
		{SpineIndex: 0, Href: "c1.xhtml", Text: "第一章开头发生了约定。这是当前页的句子。后面藏着不能剧透的终极结局。"},
		{SpineIndex: 1, Href: "c2.xhtml", Text: "第二章的秘密结局绝不能出现在未开启后续章节时。"},
	}); err != nil {
		t.Fatal(err)
	}

	system, user := diagramUserMessage(DiagramInput{
		Prompt:            "画成因果图",
		BookID:            "book-diag",
		BookTitle:         "测试小说",
		Selection:         "这是当前页的句子",
		VisibleText:       "这是当前页的句子。",
		CurrentSpineIndex: 0,
		AllowFuture:       false,
	})
	if !strings.Contains(system, spoilerGuardInstruction) {
		t.Fatalf("expected spoiler guard in diagram system prompt")
	}
	if strings.Contains(user, "终极结局") || strings.Contains(user, "第二章的秘密结局") {
		t.Fatalf("diagram user message leaked future text: %s", user)
	}
	if !strings.Contains(user, "这是当前页的句子") {
		t.Fatalf("diagram user message missing visible/selection text: %s", user)
	}

	// 带 CheckFeedback 时应附带修复提示。
	_, repairUser := diagramUserMessage(DiagramInput{
		ExistingScript: `{"diagram":1,"steps":[]}`,
		CheckFeedback:  "错误: step 1: 文本重叠",
	})
	if !strings.Contains(repairUser, "静态几何检查发现的问题") || !strings.Contains(repairUser, "文本重叠") {
		t.Fatalf("expected repair feedback in user message: %s", repairUser)
	}

	// 未打开书卡（VisibleText 为空）时，应补充之前已读章节节选，仍不能泄露后续章节。
	_, closedBookUser := diagramUserMessage(DiagramInput{
		Prompt:            "整理前文脉络",
		BookID:            "book-diag",
		BookTitle:         "测试小说",
		VisibleText:       "",
		CurrentSpineIndex: 1,
		AllowFuture:       false,
	})
	if !strings.Contains(closedBookUser, "已读前文节选") || !strings.Contains(closedBookUser, "第一章开头发生了约定") {
		t.Fatalf("expected prior chapter excerpt when VisibleText is empty: %s", closedBookUser)
	}
	if strings.Contains(closedBookUser, "第二章的秘密结局") {
		t.Fatalf("closed-book fallback leaked current/future chapter: %s", closedBookUser)
	}

	// 多本书分析：每本书各自按已读进度拼接，不能泄露各自后续章节。
	if err := insertBook(Book{
		ID: "book-diag-2", Title: "第二本书", EpubRelPath: "books/book-diag-2/book.epub", ImportedAt: nowSeconds(),
	}); err != nil {
		t.Fatal(err)
	}
	if err := insertChapters("book-diag-2", []ChapterRow{
		{SpineIndex: 0, Href: "b2-1.xhtml", Text: "第二本书开头提出了一个哲学假设。"},
		{SpineIndex: 1, Href: "b2-2.xhtml", Text: "第二本书后文的隐藏反转绝不能剧透。"},
	}); err != nil {
		t.Fatal(err)
	}
	multiSys, multiUser := diagramUserMessage(DiagramInput{
		Prompt: "对比两本书的核心冲突",
		Books: []DiagramBookContext{
			{BookID: "book-diag", BookTitle: "测试小说", VisibleText: "这是当前页的句子。", CurrentSpineIndex: 0},
			{BookID: "book-diag-2", BookTitle: "第二本书", VisibleText: "", CurrentSpineIndex: 1},
		},
		AllowFuture: false,
	})
	if !strings.Contains(multiSys, spoilerGuardInstruction) {
		t.Fatalf("multi-book diagram must include spoiler guard")
	}
	if !strings.Contains(multiUser, "参考书籍 1") || !strings.Contains(multiUser, "参考书籍 2") {
		t.Fatalf("multi-book user message should label each book: %s", multiUser)
	}
	if !strings.Contains(multiUser, "第二本书开头提出了一个哲学假设") {
		t.Fatalf("multi-book user message missing book 2 prior excerpt: %s", multiUser)
	}
	if strings.Contains(multiUser, "终极结局") || strings.Contains(multiUser, "隐藏反转") {
		t.Fatalf("multi-book user message leaked future text: %s", multiUser)
	}

	// 自动带入所选书的个人划线与评论，并按已读章节过滤后续章节划线。
	comment := "这是全书最关键的出发点"
	pageLabel := "第一章"
	if err := insertHighlight(Highlight{
		ID:     "hl-past",
		BookID: "book-diag",
		Location: BookLocation{
			BookID:     "book-diag",
			SpineIndex: 0,
			PageLabel:  &pageLabel,
		},
		Text:      "第一章开头发生了约定",
		Color:     "yellow",
		CreatedAt: nowSeconds(),
		Comment:   &comment,
	}); err != nil {
		t.Fatal(err)
	}
	if err := insertHighlight(Highlight{
		ID:     "hl-future",
		BookID: "book-diag",
		Location: BookLocation{
			BookID:     "book-diag",
			SpineIndex: 1,
		},
		Text:      "第二章的秘密结局",
		Color:     "yellow",
		CreatedAt: nowSeconds(),
	}); err != nil {
		t.Fatal(err)
	}

	_, hlUser := diagramUserMessage(DiagramInput{
		Prompt: "结合我的划线画结构图",
		Books: []DiagramBookContext{
			{BookID: "book-diag", BookTitle: "测试小说", VisibleText: "这是当前页的句子。", CurrentSpineIndex: 0},
		},
		AllowFuture: false,
	})
	if !strings.Contains(hlUser, "读者在这本书里的划线与笔记") ||
		!strings.Contains(hlUser, "第一章开头发生了约定") ||
		!strings.Contains(hlUser, "这是全书最关键的出发点") {
		t.Fatalf("expected reader highlight & comment in diagram context: %s", hlUser)
	}
	if strings.Contains(hlUser, "第二章的秘密结局") {
		t.Fatalf("future highlight leaked into spoiler-guarded diagram context: %s", hlUser)
	}
}

