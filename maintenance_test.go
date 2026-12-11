package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestDeleteBookRejectsInvalidID(t *testing.T) {
	setupIsolatedDB(t)
	// 在 booksDir 同级放一个哨兵文件，确保路径穿越 ID 不会删到外层目录。
	sentinel := filepath.Join(userDataDir, "keep-me.txt")
	if err := os.WriteFile(sentinel, []byte("ok"), 0o644); err != nil {
		t.Fatal(err)
	}

	for _, badID := range []string{"", ".", "..", "../escape", "a/b", `a\b`, "bad\x00id"} {
		if err := deleteBook(badID); err == nil {
			t.Fatalf("expected deleteBook(%q) to fail", badID)
		}
	}
	if !fileExists(sentinel) {
		t.Fatalf("sentinel file should still exist after rejected deleteBook calls")
	}
}

func TestDeleteBookAtomicCleanup(t *testing.T) {
	setupIsolatedDB(t)

	for _, id := range []string{"book-del", "book-keep"} {
		if err := insertBook(Book{
			ID:          id,
			Title:       "标题 " + id,
			EpubRelPath: "books/" + id + "/book.epub",
			ImportedAt:  nowSeconds(),
		}); err != nil {
			t.Fatal(err)
		}
		if err := insertChapters(id, []ChapterRow{{SpineIndex: 0, Href: "c1.xhtml", Text: "正文 " + id}}); err != nil {
			t.Fatal(err)
		}
		if err := ensureDir(filepath.Join(booksDir, id)); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(booksDir, id, "book.epub"), []byte("epub"), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := (Notes{}).SaveHighlight(context.Background(), SaveHighlightInput{
			BookID: id,
			Text:   "划线 " + id,
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := (Characters{}).Save(context.Background(), SaveCharacterInput{
			BookID: id,
			Name:   "角色 " + id,
		}); err != nil {
			t.Fatal(err)
		}
		if err := (Chat{}).Save(context.Background(), ChatSaveInput{
			SessionKey:    id + ":角色",
			BookID:        id,
			BookTitle:     "标题 " + id,
			CharacterName: "角色",
			Role:          "user",
			Text:          "hi",
		}); err != nil {
			t.Fatal(err)
		}
		if err := (Reading{}).SaveProgress(context.Background(), BookProgress{
			BookID: id,
			CFI:    "epubcfi(/6/2!/4)",
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := (Reading{}).SetLastBook(context.Background(), "book-del"); err != nil {
		t.Fatal(err)
	}

	if err := deleteBook("book-del"); err != nil {
		t.Fatalf("deleteBook: %v", err)
	}

	if b, err := getBook("book-del"); err != nil || b != nil {
		t.Fatalf("deleted book still present: %+v, err=%v", b, err)
	}
	if fileExists(filepath.Join(booksDir, "book-del")) {
		t.Fatalf("deleted book directory still exists")
	}
	if hs, err := listHighlights(strPtr("book-del")); err != nil || len(hs) != 0 {
		t.Fatalf("highlights should be deleted, got %d, err=%v", len(hs), err)
	}
	if cs, err := listCharacters(strPtr("book-del")); err != nil || len(cs) != 0 {
		t.Fatalf("characters should be deleted, got %d, err=%v", len(cs), err)
	}
	if p, err := (Reading{}).GetProgress(context.Background(), "book-del"); err != nil || p != nil {
		t.Fatalf("progress should be deleted, got %+v, err=%v", p, err)
	}
	if last, err := getSetting(readingLastBookKey); err != nil || last != nil {
		t.Fatalf("last book pointer should be cleared, got %v, err=%v", last, err)
	}

	// 另一本书的所有数据应完整保留。
	if b, err := getBook("book-keep"); err != nil || b == nil {
		t.Fatalf("other book should remain: %+v, err=%v", b, err)
	}
	if hs, err := listHighlights(strPtr("book-keep")); err != nil || len(hs) != 1 {
		t.Fatalf("other book highlights should remain, got %d", len(hs))
	}
	if !fileExists(filepath.Join(booksDir, "book-keep", "book.epub")) {
		t.Fatalf("other book file should remain")
	}
}

func TestHandleBooksProtocolRejectsTraversal(t *testing.T) {
	setupIsolatedDB(t)
	for _, path := range []string{"/image/", "/image/.", "/image/..", "/image/a/b", `/image/a\b`} {
		req := httptest.NewRequest(http.MethodGet, "books://localhost"+path, nil)
		rec := httptest.NewRecorder()
		handleBooksProtocol(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("path %q expected 400, got %d", path, rec.Code)
		}
	}
}

func TestCleanupOrphanImages(t *testing.T) {
	setupIsolatedDB(t)

	for name, content := range map[string]string{
		"board-rel.png":   "111",
		"board-src.png":   "2222",
		"char-avatar.png": "33333",
		"orphan.png":      "orphan-bytes",
	} {
		if err := os.WriteFile(filepath.Join(imagesDir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	if err := saveBoard(BoardData{
		ID:           "board-1",
		Name:         "主画布",
		ViewportJSON: "{}",
		NodesJSON:    `[{"id":"n1","type":"image","data":{"imageRelPath":"images/board-rel.png"}},{"id":"n2","type":"image","data":{"src":"books://localhost/image/board-src.png?v=1"}}]`,
		EdgesJSON:    "[]",
		UpdatedAt:    nowSeconds(),
	}); err != nil {
		t.Fatal(err)
	}
	charImg := "images/char-avatar.png"
	if _, err := (Characters{}).Save(context.Background(), SaveCharacterInput{
		BookID:       "b1",
		Name:         "角色",
		ImageRelPath: &charImg,
	}); err != nil {
		t.Fatal(err)
	}

	res, err := cleanupOrphanImages()
	if err != nil {
		t.Fatalf("cleanupOrphanImages: %v", err)
	}
	if res.Removed != 1 || res.FreedBytes != int64(len("orphan-bytes")) {
		t.Fatalf("unexpected cleanup result: %+v", res)
	}
	for _, kept := range []string{"board-rel.png", "board-src.png", "char-avatar.png"} {
		if !fileExists(filepath.Join(imagesDir, kept)) {
			t.Fatalf("referenced image %s was deleted", kept)
		}
	}
	if fileExists(filepath.Join(imagesDir, "orphan.png")) {
		t.Fatalf("orphan.png should have been deleted")
	}

	// 若某块画布 nodes_json 损坏，必须中止清理且不能删除任何图片。
	if err := saveBoard(BoardData{
		ID:           "board-bad",
		Name:         "坏画布",
		ViewportJSON: "{}",
		NodesJSON:    `{broken json`,
		EdgesJSON:    "[]",
		UpdatedAt:    nowSeconds(),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := cleanupOrphanImages(); err == nil {
		t.Fatalf("expected cleanupOrphanImages to abort on malformed nodes_json")
	}
	if !fileExists(filepath.Join(imagesDir, "board-rel.png")) {
		t.Fatalf("no images should be deleted when cleanup aborts")
	}
}

func TestListBackupsAndBackupNow(t *testing.T) {
	setupIsolatedDB(t)
	lib := Library{}
	ctx := context.Background()

	b1, err := lib.BackupNow(ctx)
	if err != nil {
		t.Fatalf("BackupNow: %v", err)
	}
	if !isValidBackupName(b1.Name) || b1.Size <= 0 {
		t.Fatalf("unexpected BackupInfo: %+v", b1)
	}

	list, err := lib.ListBackups(ctx)
	if err != nil {
		t.Fatalf("ListBackups: %v", err)
	}
	if len(list) < 2 {
		t.Fatalf("expected at least 2 backups (startup + BackupNow), got %d", len(list))
	}
	for i := 1; i < len(list); i++ {
		if list[i-1].Name < list[i].Name {
			t.Fatalf("ListBackups not sorted newest first: %+v", list)
		}
	}
}
