//go:build darwin

package main

// fonts.go 用 CoreText 列出本机支持中文的字体家族，给阅读设置的字体下拉用。
// 只在本机枚举，不联网；结果按进程缓存一次，重启应用才会重新检测。

/*
#cgo LDFLAGS: -framework CoreText -framework CoreFoundation
#include <CoreText/CoreText.h>
#include <CoreFoundation/CoreFoundation.h>
#include <stdbool.h>

// 用家族里任一字体的语言表判断是否覆盖中文（zh-Hans / zh-Hant / zh…）。
static bool family_supports_chinese(CFStringRef family) {
	const void *keys[] = { kCTFontFamilyNameAttribute };
	const void *values[] = { family };
	CFDictionaryRef attrs = CFDictionaryCreate(NULL, keys, values, 1,
		&kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	if (!attrs) return false;
	CTFontDescriptorRef desc = CTFontDescriptorCreateWithAttributes(attrs);
	CFRelease(attrs);
	if (!desc) return false;
	CTFontRef font = CTFontCreateWithFontDescriptor(desc, 12.0, NULL);
	CFRelease(desc);
	if (!font) return false;
	bool ok = false;
	CFArrayRef langs = CTFontCopySupportedLanguages(font);
	if (langs) {
		CFIndex n = CFArrayGetCount(langs);
		for (CFIndex i = 0; i < n; i++) {
			CFStringRef lang = (CFStringRef)CFArrayGetValueAtIndex(langs, i);
			if (lang && CFStringHasPrefix(lang, CFSTR("zh"))) { ok = true; break; }
		}
		CFRelease(langs);
	}
	CFRelease(font);
	return ok;
}
*/
import "C"

import (
	"context"
	"sort"
	"strings"
	"sync"
	"unsafe"
)

// FontCandidate 是阅读设置字体下拉里的一项；Family 直接进 CSS font-family。
type FontCandidate struct {
	Family string `json:"family"`
}

// 本机常见的中文家族排前面，其余按名字排。
var preferredCJKFamilies = []string{
	"Songti SC", "Kaiti SC", "Heiti SC", "PingFang SC",
	"Hiragino Sans GB", "Hiragino Mincho ProN", "Yuanti SC",
	"STFangsong", "STKaiti", "STSong", "STHeiti", "STXihei", "STZhongsong",
	"Lantinghei SC", "Xingkai SC", "Libian SC", "Weibei SC",
	"HanziPen SC", "Wawati SC",
	"Noto Serif CJK SC", "Noto Sans CJK SC",
	"Source Han Serif SC", "Source Han Sans SC",
}

var (
	fontsMu    sync.Mutex
	fontsCache []FontCandidate
)

// Fonts 是服务类型。
type Fonts struct{}

// List 返回本机支持中文的字体家族；第一次调用后缓存。
func (Fonts) List(ctx context.Context) ([]FontCandidate, error) {
	fontsMu.Lock()
	defer fontsMu.Unlock()
	if fontsCache != nil {
		return fontsCache, nil
	}
	names := C.CTFontManagerCopyAvailableFontFamilyNames()
	if names == 0 {
		return []FontCandidate{}, nil
	}
	defer C.CFRelease(C.CFTypeRef(names))
	count := int(C.CFArrayGetCount(names))
	families := make([]string, 0, 64)
	for i := 0; i < count; i++ {
		value := C.CFArrayGetValueAtIndex(names, C.CFIndex(i))
		family := cfStringToGo(C.CFStringRef(value))
		// 系统内部家族（.AppleSystemUIFont 之类）和占位字体不进列表。
		if family == "" || strings.HasPrefix(family, ".") || family == "LastResort" {
			continue
		}
		if bool(C.family_supports_chinese(C.CFStringRef(value))) {
			families = append(families, family)
		}
	}
	rank := func(family string) int {
		for index, preferred := range preferredCJKFamilies {
			if family == preferred {
				return index
			}
		}
		return len(preferredCJKFamilies)
	}
	sort.Slice(families, func(i, j int) bool {
		ri, rj := rank(families[i]), rank(families[j])
		if ri != rj {
			return ri < rj
		}
		return families[i] < families[j]
	})
	out := make([]FontCandidate, len(families))
	for index, family := range families {
		out[index] = FontCandidate{Family: family}
	}
	fontsCache = out
	return out, nil
}

// cfStringToGo 把 CFStringRef 转成 Go 字符串，优先走快速路径。
func cfStringToGo(ref C.CFStringRef) string {
	if ref == 0 {
		return ""
	}
	if ptr := C.CFStringGetCStringPtr(ref, C.kCFStringEncodingUTF8); ptr != nil {
		return C.GoString(ptr)
	}
	length := C.CFStringGetLength(ref)
	bufSize := C.CFStringGetMaximumSizeForEncoding(length, C.kCFStringEncodingUTF8)
	if bufSize <= 0 {
		return ""
	}
	buf := make([]byte, bufSize+1)
	var used C.CFIndex
	C.CFStringGetBytes(ref,
		C.CFRange{location: 0, length: C.CFIndex(length)},
		C.kCFStringEncodingUTF8, 0, 0,
		(*C.UInt8)(unsafe.Pointer(&buf[0])), C.CFIndex(len(buf)), &used)
	return string(buf[:used])
}
