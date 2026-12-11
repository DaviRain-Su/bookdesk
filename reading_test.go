package main

import (
	"context"
	"path/filepath"
	"sync"
	"testing"
)

// resetTestDB 让每个测试用自己的临时目录；openDB 是 sync.Once，
// 前一个测试的临时目录被删掉后句柄不能继续用。
func resetTestDB() {
	if database != nil {
		_ = database.Close()
		database = nil
	}
	dbErr = nil
	ftsReady = false
	dbOnce = sync.Once{}
}

func TestReadingStateAndProgress(t *testing.T) {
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

	ctx := context.Background()
	state, err := Reading{}.GetState(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if state.LastMode != "desk" || state.LastBookID != "" {
		t.Fatalf("initial state = %+v", state)
	}

	if err := (Reading{}).SetLastMode(ctx, "reader"); err != nil {
		t.Fatal(err)
	}
	if err := (Reading{}).SetLastBook(ctx, "book-1"); err != nil {
		t.Fatal(err)
	}
	state, err = Reading{}.GetState(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if state.LastMode != "reader" || state.LastBookID != "book-1" {
		t.Fatalf("state = %+v", state)
	}

	progress, err := Reading{}.GetProgress(ctx, "book-1")
	if err != nil || progress != nil {
		t.Fatalf("progress before save = %+v, %v", progress, err)
	}
	if err := (Reading{}).SaveProgress(ctx, BookProgress{
		BookID:     "book-1",
		CFI:        "epubcfi(/6/4!/4/2)",
		SpineIndex: 3,
		Percent:    1.7,
		Chapter:    "第一章",
	}); err != nil {
		t.Fatal(err)
	}
	progress, err = Reading{}.GetProgress(ctx, "book-1")
	if err != nil || progress == nil {
		t.Fatalf("progress after save = %+v, %v", progress, err)
	}
	if progress.CFI != "epubcfi(/6/4!/4/2)" || progress.SpineIndex != 3 || progress.Percent != 1 {
		t.Fatalf("progress = %+v", progress)
	}
	if progress.UpdatedAt == 0 {
		t.Error("updatedAt not set")
	}

	// 模式只认 reader，其余都落回书桌，避免坏数据把启动卡在全屏。
	if err := (Reading{}).SetLastMode(ctx, "something"); err != nil {
		t.Fatal(err)
	}
	state, err = Reading{}.GetState(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if state.LastMode != "desk" {
		t.Fatalf("mode = %q", state.LastMode)
	}
}

func TestReadingSettings(t *testing.T) {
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

	ctx := context.Background()
	settings, err := Reading{}.GetSettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if settings != defaultReadingSettings() {
		t.Fatalf("default settings = %+v", settings)
	}

	want := ReadingSettings{
		Theme:       "night",
		FontSize:    20,
		LineHeight:  2.1,
		ColumnWidth: 960,
		Vertical:    true,
		Convert:     "traditional",
		Zen:         true,
		Spread:      true,
	}
	if err := (Reading{}).SaveSettings(ctx, want); err != nil {
		t.Fatal(err)
	}
	settings, err = Reading{}.GetSettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if settings != want {
		t.Fatalf("settings = %+v, want %+v", settings, want)
	}

	// 越界值夹到可用范围，未知主题和转换模式落回默认。
	if err := (Reading{}).SaveSettings(ctx, ReadingSettings{
		Theme:       "sepia",
		FontSize:    99,
		LineHeight:  0.4,
		ColumnWidth: 2000,
		Convert:     "klingon",
	}); err != nil {
		t.Fatal(err)
	}
	settings, err = Reading{}.GetSettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if settings.Theme != "paper" || settings.Convert != "none" {
		t.Fatalf("fallback settings = %+v", settings)
	}
	if settings.FontSize != 24 {
		t.Errorf("font size = %d, want 24", settings.FontSize)
	}
	if settings.LineHeight != 1.5 {
		t.Errorf("line height = %v, want 1.5", settings.LineHeight)
	}
	if settings.ColumnWidth != 1600 {
		t.Errorf("column width = %d, want 1600", settings.ColumnWidth)
	}

	// 零值当作没填，不把字号压到最小值。
	if err := (Reading{}).SaveSettings(ctx, ReadingSettings{Theme: "day"}); err != nil {
		t.Fatal(err)
	}
	settings, err = Reading{}.GetSettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if settings.Theme != "day" || settings.FontSize != defaultReadingSettings().FontSize ||
		settings.LineHeight != defaultReadingSettings().LineHeight ||
		settings.ColumnWidth != defaultReadingSettings().ColumnWidth {
		t.Fatalf("zero-value settings = %+v", settings)
	}

	// 坏 JSON 不挡住阅读。
	if err := setSetting(readingSettingsKey, "{not json"); err != nil {
		t.Fatal(err)
	}
	settings, err = Reading{}.GetSettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if settings != defaultReadingSettings() {
		t.Fatalf("malformed settings = %+v", settings)
	}

	// 旧版三档栏宽自动映射到新版同档位。
	for legacy, upgraded := range map[int64]int64{620: 760, 780: 960, 940: 1200} {
		got := normalizeReadingSettings(ReadingSettings{ColumnWidth: legacy})
		if got.ColumnWidth != upgraded {
			t.Errorf("legacy column width %d = %d, want %d", legacy, got.ColumnWidth, upgraded)
		}
	}
}

func TestBookmarksCRUDAndDedup(t *testing.T) {
	setupIsolatedDB(t)
	ctx := context.Background()
	r := Reading{}

	if err := insertBook(Book{
		ID:          "book-bm",
		Title:       "书签测试",
		EpubRelPath: "books/book-bm/book.epub",
		ImportedAt:  nowSeconds(),
	}); err != nil {
		t.Fatal(err)
	}

	b1, err := r.AddBookmark(ctx, SaveBookmarkInput{
		BookID:     "book-bm",
		CFI:        "epubcfi(/6/2!/4/2)",
		SpineIndex: 1,
		PageLabel:  strPtr("第一章"),
	})
	if err != nil {
		t.Fatalf("AddBookmark 1: %v", err)
	}
	// 同 CFI 重复添加应幂等返回已有记录。
	b1Dup, err := r.AddBookmark(ctx, SaveBookmarkInput{
		BookID:     "book-bm",
		CFI:        "epubcfi(/6/2!/4/2)",
		SpineIndex: 1,
	})
	if err != nil {
		t.Fatalf("AddBookmark dup: %v", err)
	}
	if b1Dup.ID != b1.ID {
		t.Fatalf("expected duplicate bookmark to reuse id %s, got %s", b1.ID, b1Dup.ID)
	}

	b2, err := r.AddBookmark(ctx, SaveBookmarkInput{
		BookID:     "book-bm",
		CFI:        "epubcfi(/6/4!/4/6)",
		SpineIndex: 2,
		PageLabel:  strPtr("第二章"),
	})
	if err != nil {
		t.Fatalf("AddBookmark 2: %v", err)
	}

	list, err := r.ListBookmarks(ctx, "book-bm")
	if err != nil {
		t.Fatalf("ListBookmarks: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("expected 2 bookmarks, got %d", len(list))
	}

	if err := r.DeleteBookmark(ctx, b1.ID); err != nil {
		t.Fatalf("DeleteBookmark: %v", err)
	}
	list, err = r.ListBookmarks(ctx, "book-bm")
	if err != nil || len(list) != 1 || list[0].ID != b2.ID {
		t.Fatalf("expected only %s left, got %+v, err=%v", b2.ID, list, err)
	}

	// 删书应级联清理该书剩余书签。
	if err := deleteBook("book-bm"); err != nil {
		t.Fatalf("deleteBook: %v", err)
	}
	list, err = r.ListBookmarks(ctx, "book-bm")
	if err != nil || len(list) != 0 {
		t.Fatalf("expected bookmarks cleared after deleteBook, got %+v, err=%v", list, err)
	}
}

func TestListProgressReturnsAllBooks(t *testing.T) {
	setupIsolatedDB(t)
	ctx := context.Background()
	r := Reading{}

	if err := r.SaveProgress(ctx, BookProgress{
		BookID:  "b1",
		CFI:     "cfi-1",
		Percent: 0.25,
	}); err != nil {
		t.Fatal(err)
	}
	if err := r.SaveProgress(ctx, BookProgress{
		BookID:  "b2",
		CFI:     "cfi-2",
		Percent: 0.99,
	}); err != nil {
		t.Fatal(err)
	}
	if err := setSetting("unrelated.setting", "ignore-me"); err != nil {
		t.Fatal(err)
	}

	list, err := r.ListProgress(ctx)
	if err != nil {
		t.Fatalf("ListProgress: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("expected 2 progress records, got %d: %+v", len(list), list)
	}
	got := map[string]float64{}
	for _, item := range list {
		got[item.BookID] = item.Percent
	}
	if got["b1"] != 0.25 || got["b2"] != 0.99 {
		t.Fatalf("unexpected progress map: %+v", got)
	}
}
