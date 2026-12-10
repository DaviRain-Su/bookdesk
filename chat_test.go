package main

import (
	"path/filepath"
	"testing"
)

// TestChatSelfTest 用真实驱动验证 chat_messages 全链路：插入、按会话取回、
// 会话汇总、删除。数据用 zz-chat-selftest 前缀，结束时清掉，不留痕。
// 库指向临时目录：包级 userDataDir 在测试进程里是空的，不设的话
// openDB 会在当前目录（仓库根）建库。
func TestChatSelfTest(t *testing.T) {
	userDataDir = t.TempDir()
	booksDir = filepath.Join(userDataDir, "books")
	imagesDir = filepath.Join(userDataDir, "images")
	if err := openDB(); err != nil {
		t.Fatalf("openDB: %v", err)
	}
	const sessionKey = "zz-chat-selftest-session"
	const bookID = "zz-chat-selftest-book"

	messages := []ChatMessageRow{
		{ID: "zz-1", SessionKey: sessionKey, BookID: bookID, BookTitle: "自测书", CharacterName: "查理", Role: "user", Text: "第一问", CreatedAt: nowMillis()},
		{ID: "zz-2", SessionKey: sessionKey, BookID: bookID, BookTitle: "自测书", CharacterName: "查理", Role: "assistant", Text: "第一答", CreatedAt: nowMillis() + 1},
		{ID: "zz-3", SessionKey: sessionKey, BookID: bookID, BookTitle: "自测书", CharacterName: "查理", Role: "user", Text: "第二问", CreatedAt: nowMillis() + 2},
	}
	for _, m := range messages {
		if err := insertChatMessage(m); err != nil {
			t.Fatalf("insertChatMessage: %v", err)
		}
	}
	// 另一个会话一条，验证汇总互不串；带划线问答的字段验证新列。
	other := ChatMessageRow{ID: "zz-4", SessionKey: "zz-chat-selftest-other", BookID: bookID, BookTitle: "自测书", CharacterName: "一段划线", Role: "user", Text: "解释这段文字", CreatedAt: nowMillis() + 3, Selection: &[]string{"被划线的原文"}[0], Mode: &[]string{"explain"}[0]}
	if err := insertChatMessage(other); err != nil {
		t.Fatalf("insertChatMessage(other): %v", err)
	}
	t.Cleanup(func() {
		_ = deleteChatSession(sessionKey)
		_ = deleteChatSession("zz-chat-selftest-other")
	})

	rows, err := chatMessagesForSession(sessionKey)
	if err != nil {
		t.Fatalf("chatMessagesForSession: %v", err)
	}
	if len(rows) != 3 {
		t.Fatalf("want 3 messages, got %d", len(rows))
	}
	if rows[0].Text != "第一问" || rows[2].Text != "第二问" {
		t.Fatalf("messages out of order: %q, %q, %q", rows[0].Text, rows[1].Text, rows[2].Text)
	}
	if rows[1].Role != "assistant" {
		t.Fatalf("role mismatch: %q", rows[1].Role)
	}

	summaries, err := chatSessionSummaries()
	if err != nil {
		t.Fatalf("chatSessionSummaries: %v", err)
	}
	var mine, others *ChatSessionRow
	for i := range summaries {
		switch summaries[i].SessionKey {
		case sessionKey:
			mine = &summaries[i]
		case "zz-chat-selftest-other":
			others = &summaries[i]
		}
	}
	if mine == nil {
		t.Fatal("session summary missing")
	}
	if mine.LastText != "第二问" {
		t.Fatalf("LastText = %q, want 第二问", mine.LastText)
	}
	if mine.MessageCount != 3 {
		t.Fatalf("MessageCount = %d, want 3", mine.MessageCount)
	}
	if mine.CharacterName != "查理" || mine.BookTitle != "自测书" {
		t.Fatalf("summary fields wrong: %+v", mine)
	}
	if others == nil || others.MessageCount != 1 {
		t.Fatalf("other session summary wrong: %+v", others)
	}
	if others.Selection == nil || *others.Selection != "被划线的原文" {
		t.Fatalf("selection roundtrip failed: %+v", others.Selection)
	}
	if others.Mode == nil || *others.Mode != "explain" {
		t.Fatalf("mode roundtrip failed: %+v", others.Mode)
	}
	// 人物对话的两列应为 NULL。
	if mine.Selection != nil || mine.Mode != nil {
		t.Fatalf("character session should have nil selection/mode: %+v", mine)
	}

	one, err := chatSessionSummary(sessionKey)
	if err != nil || one == nil || one.LastText != "第二问" {
		t.Fatalf("chatSessionSummary: got %+v err %v", one, err)
	}
	if missing, err := chatSessionSummary("zz-chat-selftest-none"); err != nil || missing != nil {
		t.Fatalf("missing session should be nil, got %+v err %v", missing, err)
	}

	if err := deleteChatSession(sessionKey); err != nil {
		t.Fatalf("deleteChatSession: %v", err)
	}
	after, err := chatMessagesForSession(sessionKey)
	if err != nil || len(after) != 0 {
		t.Fatalf("after delete: %d rows err %v", len(after), err)
	}
}
