package main

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

func nowSeconds() int64 { return time.Now().Unix() }

func nowMillis() int64 { return time.Now().UnixMilli() }

// newID 生成 "book-1a2b3c4d5e6f7788" 这样的本地 id。
func newID(prefix string) string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%s-%d", prefix, time.Now().UnixNano())
	}
	return prefix + "-" + hex.EncodeToString(b[:])
}

// newUUID 给 Pi 的 --session-id 用，必须是标准 UUID。
func newUUID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func ensureDir(dir string) error { return os.MkdirAll(dir, 0o755) }

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func readFileLimit(path string, limit int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, limit))
}

func writeFile(path string, data []byte) error {
	if dir := filepath.Dir(path); dir != "" {
		_ = os.MkdirAll(dir, 0o755)
	}
	return os.WriteFile(path, data, 0o644)
}

func copyFile(src, dest string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	if dir := filepath.Dir(dest); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	out, err := os.Create(dest)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func baseName(path string) string { return filepath.Base(path) }

func extensionLower(path string) string { return strings.ToLower(filepath.Ext(path)) }

// indexRangeIgnoreCase 在 haystack 中大小写不敏感查找 needle，返回原文中的字节区间 [start, end)。
// 逐 rune 匹配避免 Unicode 大小写映射改变 UTF-8 字节长度（如 İ / K）时偏移错位或越界。
func indexRangeIgnoreCase(haystack, needle string) (int, int, bool) {
	if needle == "" {
		return 0, 0, false
	}
	hasCaseFold := false
	for _, r := range needle {
		if unicode.SimpleFold(r) != r {
			hasCaseFold = true
			break
		}
	}
	if !hasCaseFold {
		idx := strings.Index(haystack, needle)
		if idx < 0 {
			return 0, 0, false
		}
		return idx, idx + len(needle), true
	}
	nRunes := make([]rune, 0, len(needle))
	for _, r := range needle {
		nRunes = append(nRunes, unicode.ToLower(r))
	}
	first := nRunes[0]
	for i := 0; i < len(haystack); {
		r, w := utf8.DecodeRuneInString(haystack[i:])
		if unicode.ToLower(r) == first {
			j := i + w
			matched := true
			for k := 1; k < len(nRunes); k++ {
				if j >= len(haystack) {
					matched = false
					break
				}
				hr, hw := utf8.DecodeRuneInString(haystack[j:])
				if unicode.ToLower(hr) != nRunes[k] {
					matched = false
					break
				}
				j += hw
			}
			if matched {
				return i, j, true
			}
		}
		i += w
	}
	return 0, 0, false
}

func indexOfIgnoreCase(haystack, needle string) int {
	start, _, ok := indexRangeIgnoreCase(haystack, needle)
	if !ok {
		return -1
	}
	return start
}

// floorCharBoundary 把字节位置退到 UTF-8 字符边界。
func floorCharBoundary(text string, pos int) int {
	if pos > len(text) {
		pos = len(text)
	}
	for pos > 0 && pos < len(text) && text[pos]&0xC0 == 0x80 {
		pos--
	}
	return pos
}

// ceilCharBoundary 把字节位置进到 UTF-8 字符边界。
func ceilCharBoundary(text string, pos int) int {
	if pos > len(text) {
		pos = len(text)
	}
	for pos < len(text) && text[pos]&0xC0 == 0x80 {
		pos++
	}
	return pos
}

// utf16Len 数前 byteLen 个字节里有多少个 UTF-16 码元。
// epub.js 的 range 用 UTF-16 偏移，高亮区间要对齐它。
func utf16Len(text string, byteLen int) int64 {
	if byteLen > len(text) {
		byteLen = len(text)
	}
	var units int64
	for i := 0; i < byteLen; {
		r, size := utf8.DecodeRuneInString(text[i:])
		if r > 0xFFFF {
			units += 2
		} else {
			units++
		}
		i += size
	}
	return units
}

// splitCommand 按空白把设置里的命令拆成 argv。
func splitCommand(command string) []string {
	return strings.Fields(strings.TrimSpace(command))
}
