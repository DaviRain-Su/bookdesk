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
	"testing"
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
			MaxTokens    int64  `json:"max_tokens"`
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
	<-first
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
	if translate := selectionSystemPrompt("translate", "论语", true); !strings.Contains(translate, "翻译") {
		t.Fatalf("detailed translate should keep the translation prompt: %s", translate)
	}
}
