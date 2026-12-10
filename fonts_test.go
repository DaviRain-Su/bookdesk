//go:build darwin

package main

import (
	"context"
	"strings"
	"testing"
)

// 本机枚举应该给出支持中文的家族；macOS 自带宋体和苹方，列表不该是空的。
// 非 macOS 的兜底返回空列表（见 fonts_other.go），这个断言只在 macOS 有意义。
func TestFontsListReturnsCJKFamilies(t *testing.T) {
	list, err := (Fonts{}).List(context.Background())
	if err != nil {
		t.Fatalf("Fonts.List: %v", err)
	}
	if len(list) < 3 {
		t.Fatalf("expected several CJK font families, got %d: %+v", len(list), list)
	}
	seen := map[string]bool{}
	for _, candidate := range list {
		seen[candidate.Family] = true
		if strings.Contains(candidate.Family, ".") || candidate.Family == "LastResort" {
			t.Fatalf("system placeholder family leaked into the list: %q", candidate.Family)
		}
	}
	if !seen["Songti SC"] && !seen["PingFang SC"] && !seen["Heiti SC"] {
		t.Fatalf("expected a known macOS CJK family in the list")
	}
}
