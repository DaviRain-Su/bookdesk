package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/plugins/sqlite"
)

// backupNames 列出备份目录里的快照文件名（已排序，按名即按时间）。
func backupNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		t.Fatalf("read backups dir: %v", err)
	}
	var names []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasPrefix(entry.Name(), "bookdesk-") && strings.HasSuffix(entry.Name(), ".db") {
			names = append(names, entry.Name())
		}
	}
	return names
}

// 启动备份：openDB 后 backups/ 里有库快照，内容可用。
func TestDatabaseStartupBackup(t *testing.T) {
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

	// 库里有数据之后快照也应该带上它。openDB 启动时已经备份过一份（那时
	// 还没有书），先清掉再手工触发，只验证这一份的命名与内容。
	if err := os.RemoveAll(filepath.Join(dir, "backups")); err != nil {
		t.Fatal(err)
	}
	if err := insertBook(Book{
		ID:          "book-backup",
		Title:       "备份测试",
		EpubRelPath: "books/book-backup/book.epub",
		ImportedAt:  nowSeconds(),
	}); err != nil {
		t.Fatalf("insertBook: %v", err)
	}
	if err := backupDatabase(database, context.Background()); err != nil {
		t.Fatalf("backupDatabase: %v", err)
	}

	names := backupNames(t, filepath.Join(dir, "backups"))
	if len(names) != 1 {
		t.Fatalf("expected 1 backup file, got %d: %v", len(names), names)
	}
	if !strings.HasPrefix(names[0], "bookdesk-") || !strings.HasSuffix(names[0], ".db") {
		t.Fatalf("unexpected backup name: %s", names[0])
	}

	// 快照是独立完整的库：直接打开它，能查到刚插的书。
	snapshot, err := sqlite.Open(context.Background(), filepath.Join(dir, "backups", names[0]), sqlite.OpenOptions{})
	if err != nil {
		t.Fatalf("open snapshot: %v", err)
	}
	defer func() { _ = snapshot.Close() }()
	rows, err := snapshot.Query(context.Background(), "SELECT id, title FROM books")
	if err != nil {
		t.Fatalf("query snapshot: %v", err)
	}
	if len(rows.Values) != 1 || asString(rows.Values[0][0]) != "book-backup" || asString(rows.Values[0][1]) != "备份测试" {
		t.Fatalf("snapshot content mismatch: %+v", rows.Values)
	}
}

// 超过上限的旧备份会被清掉，只留最近 5 份。
func TestDatabaseBackupRotation(t *testing.T) {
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

	// 手工铺 7 份「旧」备份，再触发两次备份，看是否只剩 5 份。
	backupDir := filepath.Join(dir, "backups")
	if err := os.MkdirAll(backupDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 7; i++ {
		name := "bookdesk-20200101-00000" + string(rune('0'+i)) + ".db"
		if err := os.WriteFile(filepath.Join(backupDir, name), []byte("old"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 2; i++ {
		if err := backupDatabase(database, context.Background()); err != nil {
			t.Fatalf("backupDatabase: %v", err)
		}
	}
	names := backupNames(t, backupDir)
	if len(names) != 5 {
		t.Fatalf("expected 5 backups after rotation, got %d: %v", len(names), names)
	}
	// 最旧的两份应该已被清掉。
	for _, name := range names {
		if strings.HasSuffix(name, "-000000.db") || strings.HasSuffix(name, "-000001.db") {
			t.Fatalf("stale backup survived rotation: %s", name)
		}
	}
}

// 备份落盘后不得遗留 .tmp 临时文件；若读取源库失败，不得删除任何已有旧备份。
func TestDatabaseBackupAtomicAndKeepsOldOnFailure(t *testing.T) {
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

	backupDir := filepath.Join(dir, "backups")
	entries, err := os.ReadDir(backupDir)
	if err != nil {
		t.Fatalf("read backups dir: %v", err)
	}
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name(), ".tmp") {
			t.Fatalf("unexpected temp file left behind: %s", entry.Name())
		}
	}

	// 另建一个目录放 5 份既有备份，并把 bookdesk.db 设为目录以触发拷贝阶段失败。
	failDir := t.TempDir()
	failBackups := filepath.Join(failDir, "backups")
	if err := os.MkdirAll(failBackups, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(failDir, "bookdesk.db"), 0o755); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5; i++ {
		name := "bookdesk-20210101-00000" + string(rune('0'+i)) + ".db"
		if err := os.WriteFile(filepath.Join(failBackups, name), []byte("keep"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	prevUserDataDir := userDataDir
	userDataDir = failDir
	defer func() { userDataDir = prevUserDataDir }()

	if err := backupDatabase(database, context.Background()); err == nil {
		t.Fatalf("expected backupDatabase to fail when source bookdesk.db is unreadable")
	}

	kept := backupNames(t, failBackups)
	if len(kept) != 5 {
		t.Fatalf("expected all 5 existing backups to remain untouched on failure, got %d: %v", len(kept), kept)
	}
	failEntries, err := os.ReadDir(failBackups)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range failEntries {
		if strings.HasSuffix(entry.Name(), ".tmp") {
			t.Fatalf("unexpected temp file left behind after failed backup: %s", entry.Name())
		}
	}
}
