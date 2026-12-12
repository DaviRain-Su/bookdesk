package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestUpdateBookAndCoverLifecycle(t *testing.T) {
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
	if err := insertBook(Book{
		ID:          "book-edit-1",
		Title:       "旧书名",
		EpubRelPath: "books/book-edit-1/book.epub",
		ImportedAt:  nowSeconds(),
	}); err != nil {
		t.Fatalf("insertBook: %v", err)
	}

	// 1. 拒绝空书名与非法 ID
	if _, err := (Library{}).UpdateBook(ctx, UpdateBookInput{ID: "book-edit-1", Title: "   "}); err == nil {
		t.Fatal("expected error for blank title")
	}
	if _, err := (Library{}).UpdateBook(ctx, UpdateBookInput{ID: "../bad", Title: "测试"}); err == nil {
		t.Fatal("expected error for unsafe book id")
	}

	// 2. 更新书名、作者、合集
	updated, err := (Library{}).UpdateBook(ctx, UpdateBookInput{
		ID:         "book-edit-1",
		Title:      "  置身事内  ",
		Author:     strPtr("  兰小欢  "),
		Collection: strPtr(" 经济 "),
	})
	if err != nil {
		t.Fatalf("UpdateBook: %v", err)
	}
	if updated.Title != "置身事内" || deref(updated.Author) != "兰小欢" || deref(updated.Collection) != "经济" {
		t.Fatalf("unexpected updated book: %+v", updated)
	}

	// 3. 替换封面并校验旧封面清理
	firstImg := filepath.Join(dir, "first.png")
	secondImg := filepath.Join(dir, "second.jpg")
	if err := os.WriteFile(firstImg, []byte("png-1"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(secondImg, []byte("jpg-2"), 0o644); err != nil {
		t.Fatal(err)
	}

	withCover1, err := setBookCoverFromFile("book-edit-1", firstImg)
	if err != nil {
		t.Fatalf("setBookCoverFromFile #1: %v", err)
	}
	if withCover1.CoverRelPath == nil || !strings.HasSuffix(*withCover1.CoverRelPath, ".png") {
		t.Fatalf("expected png cover path, got %+v", withCover1.CoverRelPath)
	}
	firstSaved := filepath.Join(dir, *withCover1.CoverRelPath)
	if !fileExists(firstSaved) {
		t.Fatalf("first cover file not written: %s", firstSaved)
	}

	withCover2, err := setBookCoverFromFile("book-edit-1", secondImg)
	if err != nil {
		t.Fatalf("setBookCoverFromFile #2: %v", err)
	}
	if withCover2.CoverRelPath == nil || !strings.HasSuffix(*withCover2.CoverRelPath, ".jpg") {
		t.Fatalf("expected jpg cover path, got %+v", withCover2.CoverRelPath)
	}
	secondSaved := filepath.Join(dir, *withCover2.CoverRelPath)
	if !fileExists(secondSaved) {
		t.Fatalf("second cover file not written: %s", secondSaved)
	}
	if fileExists(firstSaved) {
		t.Fatalf("old cover file was not cleaned up: %s", firstSaved)
	}

	// 4. 清除封面后文件移除且数据库置空
	cleared, err := (Library{}).ClearCover(ctx, "book-edit-1")
	if err != nil {
		t.Fatalf("ClearCover: %v", err)
	}
	if cleared.CoverRelPath != nil {
		t.Fatalf("expected nil cover after clear, got %+v", cleared.CoverRelPath)
	}
	if fileExists(secondSaved) {
		t.Fatalf("cleared cover file still exists: %s", secondSaved)
	}

	// 5. 拒绝不支持的扩展名
	badFile := filepath.Join(dir, "bad.txt")
	_ = os.WriteFile(badFile, []byte("not-img"), 0o644)
	if _, err := setBookCoverFromFile("book-edit-1", badFile); err == nil {
		t.Fatal("expected error for unsupported cover extension")
	}
}
