//go:build !darwin

package main

import "context"

// FontCandidate 是阅读设置字体下拉里的一项；Family 直接进 CSS font-family。
type FontCandidate struct {
	Family string `json:"family"`
}

// Fonts 是服务类型。
type Fonts struct{}

// List 在非 macOS 平台上返回空列表，前端自动退回内置预设字体。
func (Fonts) List(ctx context.Context) ([]FontCandidate, error) {
	return []FontCandidate{}, nil
}
