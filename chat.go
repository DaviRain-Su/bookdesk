package main

import (
	"context"
	"strings"
)

// 对话中心的数据层：每条消息落库，切换人物、重启 app、清除记忆
// 都以库为准。sessionKey 由前端生成（characterId 优先），
// 一个人物一段会话，和 Agent 侧的 sessionKey 是同一个值。

// Chat 是服务类型。
type Chat struct{}

// ChatSaveInput 是前端要落库的一条消息。ID 和时间由这边生成。
type ChatSaveInput struct {
	SessionKey    string `json:"sessionKey"`
	BookID        string `json:"bookId"`
	BookTitle     string `json:"bookTitle"`
	CharacterName string `json:"characterName"`
	Role          string `json:"role"`
	Text          string `json:"text"`
	// Selection 是划线问答的原文；人物对话为空。Mode 是 ask/explain/translate。
	Selection *string `json:"selection"`
	Mode      *string `json:"mode"`
}

// ChatMessageRow 是对话里的一条消息，展示与落库同构。
type ChatMessageRow struct {
	ID            string  `json:"id"`
	SessionKey    string  `json:"sessionKey"`
	BookID        string  `json:"bookId"`
	BookTitle     string  `json:"bookTitle"`
	CharacterName string  `json:"characterName"`
	Role          string  `json:"role"`
	Text          string  `json:"text"`
	CreatedAt     int64   `json:"createdAt"`
	Selection     *string `json:"selection"`
	Mode          *string `json:"mode"`
}

// ChatSessionRow 是会话列表里的一项：一段对话的最新状态。
type ChatSessionRow struct {
	SessionKey    string  `json:"sessionKey"`
	BookID        string  `json:"bookId"`
	BookTitle     string  `json:"bookTitle"`
	CharacterName string  `json:"characterName"`
	LastText      string  `json:"lastText"`
	LastAt        int64   `json:"lastAt"`
	MessageCount  int64   `json:"messageCount"`
	Selection     *string `json:"selection"`
	Mode          *string `json:"mode"`
}

func (Chat) Save(ctx context.Context, input ChatSaveInput) error {
	key := strings.TrimSpace(input.SessionKey)
	text := strings.TrimSpace(input.Text)
	if key == "" || text == "" {
		return nil
	}
	role := strings.TrimSpace(input.Role)
	if role != "user" && role != "assistant" {
		return nil
	}
	return insertChatMessage(ChatMessageRow{
		ID:            newID("chat"),
		SessionKey:    key,
		BookID:        input.BookID,
		BookTitle:     input.BookTitle,
		CharacterName: input.CharacterName,
		Role:          role,
		Text:          text,
		CreatedAt:     nowMillis(),
		Selection:     input.Selection,
		Mode:          input.Mode,
	})
}

// Session 返回一段会话的最新状态；没有历史时为 nil。
func (Chat) Session(ctx context.Context, sessionKey string) (*ChatSessionRow, error) {
	return chatSessionSummary(strings.TrimSpace(sessionKey))
}

// List 按时间顺序返回一段会话的全部消息。
func (Chat) List(ctx context.Context, sessionKey string) ([]ChatMessageRow, error) {
	return chatMessagesForSession(strings.TrimSpace(sessionKey))
}

// Sessions 返回所有有历史的会话，最近活跃的在前。
func (Chat) Sessions(ctx context.Context) ([]ChatSessionRow, error) {
	return chatSessionSummaries()
}

// Delete 清掉一段会话的落库历史（配合 Ai.forgetSession）。
func (Chat) Delete(ctx context.Context, sessionKey string) error {
	return deleteChatSession(strings.TrimSpace(sessionKey))
}
