package main

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

func setupIsolatedDB(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	resetTestDB()
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := ensureDir(imagesDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatalf("openDB: %v", err)
	}
}

func TestIndexRangeIgnoreCaseUnicodeLengthChanges(t *testing.T) {
	// U+0130 (İ, 2 bytes) 和 U+212A (K, 3 bytes) 大小写折叠后 UTF-8 字节长度会变化。
	text := "İstanbul 和 300K 温度里的 target 词"
	start, end, ok := indexRangeIgnoreCase(text, "TARGET")
	if !ok {
		t.Fatalf("expected to find TARGET")
	}
	if text[start:end] != "target" {
		t.Fatalf("slice = %q, want %q", text[start:end], "target")
	}

	kStart, kEnd, kOk := indexRangeIgnoreCase(text, "300k")
	if !kOk {
		t.Fatalf("expected to match 300K with 300k")
	}
	if text[kStart:kEnd] != "300K" {
		t.Fatalf("slice = %q, want %q", text[kStart:kEnd], "300K")
	}
}

func TestSearchStrictlyRespectsMaxHitsPerBook(t *testing.T) {
	setupIsolatedDB(t)
	if err := insertBook(Book{
		ID:          "book-cap",
		Title:       "命中上限测试",
		EpubRelPath: "books/book-cap/book.epub",
		ImportedAt:  nowSeconds(),
	}); err != nil {
		t.Fatal(err)
	}
	var chapters []ChapterRow
	for i := 0; i < 6; i++ {
		chapters = append(chapters, ChapterRow{
			SpineIndex: int64(i),
			Href:       "ch.xhtml",
			Text:       strings.Repeat("量子计算 ", 10),
		})
	}
	if err := insertChapters("book-cap", chapters); err != nil {
		t.Fatal(err)
	}

	hits, err := runSearch("量子计算", nil)
	if err != nil {
		t.Fatalf("runSearch: %v", err)
	}
	if len(hits) != maxHitsPerBook {
		t.Fatalf("hits = %d, want exact cap %d", len(hits), maxHitsPerBook)
	}
}

func TestBuiltinRememberKeepsUserAssistantPairs(t *testing.T) {
	key := "test:pair-boundary"
	builtinForget(key)
	// 每条超过 6000 字，3 轮总长 > 24000，裁剪必须落在偶数下标以保证首条为 user。
	u := strings.Repeat("问", 7000)
	a := strings.Repeat("答", 7000)
	builtinRemember(key, u, a)
	builtinRemember(key, u, a)
	builtinRemember(key, u, a)

	turns := builtinSession(key)
	if len(turns) == 0 || len(turns)%2 != 0 {
		t.Fatalf("turns len = %d, want non-zero even", len(turns))
	}
	if turns[0].Role != "user" {
		t.Fatalf("first message role = %q, want user", turns[0].Role)
	}
	for i := 0; i < len(turns); i += 2 {
		if turns[i].Role != "user" || turns[i+1].Role != "assistant" {
			t.Fatalf("broken alternation at %d: %+v", i, turns)
		}
	}

	// 连续 cancel 同一个 turnID 不应 panic。
	stop := builtinRegister("dup-cancel")
	builtinCancel("dup-cancel")
	builtinCancel("dup-cancel")
	select {
	case <-stop:
	default:
		t.Fatalf("stop channel should be closed")
	}
}

func TestNativeCheckReportsNonZeroExit(t *testing.T) {
	res := nativeCheck(context.Background(), nativePi, "/nonexistent-binary-bookdesk-test", t.TempDir())
	if res.OK {
		t.Fatalf("expected non-existent command to fail nativeCheck, got %+v", res)
	}
	if strings.TrimSpace(res.Message) == "" {
		t.Fatalf("expected failure diagnostic message")
	}
}

func TestAcpForgetSessionDoesNotDeleteUnrelatedSettings(t *testing.T) {
	setupIsolatedDB(t)
	if err := setSetting("custom.setting\x1fchar-1", "keep-me"); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(acpSessionSettingKey("npx -y pi-acp", "char-1"), "sid-1"); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(nativeSessionSettingKey(nativePi, "char-1"), "pid-1"); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(nativeSessionSettingKey(nativeCodex, "char-1"), "cid-1"); err != nil {
		t.Fatal(err)
	}

	acpForgetSession("char-1")

	if got, _ := getSetting("custom.setting\x1fchar-1"); got == nil || *got != "keep-me" {
		t.Fatalf("unrelated setting was deleted or modified: %v", got)
	}
	if got, _ := getSetting(acpSessionSettingKey("npx -y pi-acp", "char-1")); got != nil {
		t.Fatalf("acp session was not deleted: %v", *got)
	}
	if got, _ := getSetting(nativeSessionSettingKey(nativePi, "char-1")); got != nil {
		t.Fatalf("pi session was not deleted: %v", *got)
	}
	if got, _ := getSetting(nativeSessionSettingKey(nativeCodex, "char-1")); got != nil {
		t.Fatalf("codex session was not deleted: %v", *got)
	}
}

func TestBoardRenamePreservesFolderAndOneTimeLegacyRename(t *testing.T) {
	setupIsolatedDB(t)
	ctx := context.Background()
	board, err := (Board{}).Create(ctx, "原名")
	if err != nil {
		t.Fatal(err)
	}
	if err := (Board{}).SetFolder(ctx, board.ID, "读书笔记"); err != nil {
		t.Fatal(err)
	}
	summary, err := (Board{}).Rename(ctx, board.ID, "我的白板")
	if err != nil {
		t.Fatal(err)
	}
	if summary.Folder == nil || *summary.Folder != "读书笔记" {
		t.Fatalf("Rename dropped folder: %+v", summary)
	}

	// 再次运行 migrate 不应覆盖用户主动改成「我的白板」的画布名。
	d, err := db()
	if err != nil {
		t.Fatal(err)
	}
	if err := migrate(d); err != nil {
		t.Fatal(err)
	}
	loaded, err := (Board{}).Load(ctx, board.ID)
	if err != nil || loaded == nil {
		t.Fatalf("Load: %v", err)
	}
	if loaded.Name != "我的白板" {
		t.Fatalf("migrate overwrote user board name to %q", loaded.Name)
	}
}
