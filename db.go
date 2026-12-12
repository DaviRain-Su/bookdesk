package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/egoist/mygo/plugins/sqlite"
)

var (
	dbOnce   sync.Once
	database *sqlite.DB
	dbErr    error
	ftsReady bool
)

func openDB() error {
	dbOnce.Do(func() {
		database, dbErr = sqlite.Open(context.Background(), filepath.Join(userDataDir, "bookdesk.db"), sqlite.OpenOptions{
			BusyTimeout: 5 * time.Second,
		})
		if dbErr != nil {
			return
		}
		ctx := context.Background()
		for _, pragma := range []string{
			"PRAGMA journal_mode = WAL",
			"PRAGMA synchronous = NORMAL",
			"PRAGMA foreign_keys = ON",
			"PRAGMA cache_size = -16000",
			"PRAGMA temp_store = MEMORY",
		} {
			_, _ = database.Execute(ctx, pragma)
		}
		// 先备份再迁移：迁移本身出问题时还有旧结构的快照可退回。
		if err := backupDatabase(database, ctx); err != nil {
			log.Printf("启动备份数据库失败: %v", err)
		}
		dbErr = migrate(database)
	})
	return dbErr
}

func isSafeID(id string) bool {
	return id != "" && id != "." && id != ".." && !strings.ContainsAny(id, "/\\\x00")
}

// backupDatabase 每次启动把库文件快照进 userData/backups/，保留最近 5 份。
// 插件的 authorizer 禁止 VACUUM INTO（防止写插件目录之外的文件），所以改用
// wal_checkpoint(TRUNCATE) 把 WAL 合回主库后再流式写入临时文件并原子改名；
// 只有新快照确认落盘后才清理最旧的备份，避免失败时白丢旧快照。
func backupDatabase(d *sqlite.DB, ctx context.Context) error {
	_, err := backupDatabaseWithInfo(d, ctx)
	return err
}

func backupDatabaseWithInfo(d *sqlite.DB, ctx context.Context) (BackupInfo, error) {
	backupDir := filepath.Join(userDataDir, "backups")
	if err := os.MkdirAll(backupDir, 0o755); err != nil {
		return BackupInfo{}, err
	}
	if _, err := d.Execute(ctx, "PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
		return BackupInfo{}, err
	}

	stamp := time.Now().Format("20060102-150405.000000")
	name := "bookdesk-" + stamp + ".db"
	target := filepath.Join(backupDir, name)
	tmpPath := target + ".tmp"

	src, err := os.Open(filepath.Join(userDataDir, "bookdesk.db"))
	if err != nil {
		return BackupInfo{}, err
	}
	defer src.Close()

	dst, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return BackupInfo{}, err
	}
	if _, err := io.Copy(dst, src); err != nil {
		_ = dst.Close()
		_ = os.Remove(tmpPath)
		return BackupInfo{}, err
	}
	if err := dst.Sync(); err != nil {
		_ = dst.Close()
		_ = os.Remove(tmpPath)
		return BackupInfo{}, err
	}
	if err := dst.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return BackupInfo{}, err
	}
	if err := os.Rename(tmpPath, target); err != nil {
		_ = os.Remove(tmpPath)
		return BackupInfo{}, err
	}

	const keep = 5
	if entries, err := os.ReadDir(backupDir); err == nil {
		var backups []string
		for _, entry := range entries {
			if !entry.IsDir() && strings.HasPrefix(entry.Name(), "bookdesk-") && strings.HasSuffix(entry.Name(), ".db") {
				backups = append(backups, entry.Name())
			}
		}
		for len(backups) > keep {
			_ = os.Remove(filepath.Join(backupDir, backups[0]))
			backups = backups[1:]
		}
	}

	info, err := os.Stat(target)
	if err != nil {
		return BackupInfo{Name: name}, nil
	}
	return BackupInfo{
		Name:    name,
		Size:    info.Size(),
		ModTime: info.ModTime().Unix(),
	}, nil
}

func db() (*sqlite.DB, error) {
	if err := openDB(); err != nil {
		return nil, err
	}
	return database, nil
}

// ensureColumns 在旧库上批量补齐缺失列；只查一次表结构以减少启动往返。
func ensureColumns(d *sqlite.DB, table string, cols [][2]string) error {
	rows, err := d.Query(context.Background(), "PRAGMA table_info("+table+")")
	if err != nil {
		return err
	}
	existing := make(map[string]bool, len(rows.Values))
	for _, row := range rows.Values {
		if len(row) > 1 {
			existing[asString(row[1])] = true
		}
	}
	for _, col := range cols {
		if existing[col[0]] {
			continue
		}
		if _, err := d.Execute(context.Background(), col[1]); err != nil {
			return err
		}
	}
	return nil
}

func migrate(d *sqlite.DB) error {
	ctx := context.Background()
	statements := []string{
		`CREATE TABLE IF NOT EXISTS books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT,
  language TEXT,
  cover_rel_path TEXT,
  epub_rel_path TEXT NOT NULL,
  collection TEXT,
  imported_at INTEGER NOT NULL
)`,
		`CREATE TABLE IF NOT EXISTS book_text (
  book_id TEXT NOT NULL,
  spine_index INTEGER NOT NULL,
  href TEXT,
  text TEXT NOT NULL,
  PRIMARY KEY (book_id, spine_index)
)`,
		`CREATE TABLE IF NOT EXISTS highlights (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  cfi TEXT,
  spine_index INTEGER NOT NULL DEFAULT 0,
  href TEXT,
  char_offset INTEGER,
  text TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'yellow',
  created_at INTEGER NOT NULL,
  page_label TEXT,
  comment TEXT
)`,
		`CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT,
  body TEXT,
  quote TEXT,
  quote_book_id TEXT,
  quote_cfi TEXT,
  quote_spine_index INTEGER,
  quote_href TEXT,
  quote_char_offset INTEGER,
  image_rel_path TEXT,
  source_book_id TEXT,
  character_name TEXT,
  origin TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  quote_page_label TEXT
)`,
		`CREATE TABLE IF NOT EXISTS whiteboards (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  viewport_json TEXT NOT NULL DEFAULT '{}',
  nodes_json TEXT NOT NULL DEFAULT '[]',
  edges_json TEXT NOT NULL DEFAULT '[]',
  folder TEXT,
  updated_at INTEGER NOT NULL
)`,
		`CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  image_rel_path TEXT,
  created_at INTEGER NOT NULL
)`,
		`CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
)`,
		`CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  book_id TEXT NOT NULL,
  book_title TEXT NOT NULL,
  character_name TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  selection TEXT,
  mode TEXT,
  created_at INTEGER NOT NULL
)`,
		`CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  cfi TEXT NOT NULL,
  spine_index INTEGER NOT NULL DEFAULT 0,
  page_label TEXT,
  excerpt TEXT,
  created_at INTEGER NOT NULL
)`,
		"CREATE INDEX IF NOT EXISTS idx_highlights_book ON highlights(book_id)",
		"CREATE INDEX IF NOT EXISTS idx_highlights_book_cfi ON highlights(book_id, cfi)",
		"CREATE INDEX IF NOT EXISTS idx_cards_source ON cards(source_book_id)",
		"CREATE INDEX IF NOT EXISTS idx_cards_quote_book ON cards(quote_book_id)",
		"CREATE INDEX IF NOT EXISTS idx_characters_book ON characters(book_id)",
		"CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_key, created_at)",
		"CREATE INDEX IF NOT EXISTS idx_chat_messages_book ON chat_messages(book_id)",
		"CREATE INDEX IF NOT EXISTS idx_bookmarks_book ON bookmarks(book_id, created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_bookmarks_book_cfi ON bookmarks(book_id, cfi)",
	}
	schemaBatch := make([]sqlite.Statement, len(statements))
	for i, sql := range statements {
		schemaBatch[i] = sqlite.Statement{SQL: sql}
	}
	if _, err := d.Transaction(ctx, schemaBatch); err != nil {
		return err
	}

	// 旧版本把默认画布叫「我的白板」，仅在首次升级时迁移一次，不再覆盖用户之后手动改回的名字。
	if renamed, _ := getSettingDB(d, "migration.renameDefaultBoard"); renamed == nil {
		if _, err := d.Execute(ctx, "UPDATE whiteboards SET name = '我的画布' WHERE name = '我的白板'"); err != nil {
			return err
		}
		_ = setSettingDB(d, "migration.renameDefaultBoard", "1")
	}

	// 兼容旧库缺失列，按表合并检查减少 PRAGMA 往返。
	if err := ensureColumns(d, "books", [][2]string{
		{"collection", "ALTER TABLE books ADD COLUMN collection TEXT"},
	}); err != nil {
		return err
	}
	if err := ensureColumns(d, "whiteboards", [][2]string{
		{"folder", "ALTER TABLE whiteboards ADD COLUMN folder TEXT"},
	}); err != nil {
		return err
	}
	if err := ensureColumns(d, "highlights", [][2]string{
		{"page_label", "ALTER TABLE highlights ADD COLUMN page_label TEXT"},
		{"comment", "ALTER TABLE highlights ADD COLUMN comment TEXT"},
	}); err != nil {
		return err
	}
	if err := ensureColumns(d, "cards", [][2]string{
		{"quote_page_label", "ALTER TABLE cards ADD COLUMN quote_page_label TEXT"},
		{"origin", "ALTER TABLE cards ADD COLUMN origin TEXT"},
	}); err != nil {
		return err
	}
	if err := backfillAICardOrigins(d); err != nil {
		return err
	}
	if err := ensureColumns(d, "chat_messages", [][2]string{
		{"selection", "ALTER TABLE chat_messages ADD COLUMN selection TEXT"},
		{"mode", "ALTER TABLE chat_messages ADD COLUMN mode TEXT"},
	}); err != nil {
		return err
	}

	// 中文按二元组建 FTS5 索引；建不出来时退回 instr 子串搜索。
	if _, err := d.Execute(ctx, `CREATE VIRTUAL TABLE IF NOT EXISTS book_text_fts USING fts5(
  search_text,
  book_id UNINDEXED,
  spine_index UNINDEXED,
  tokenize = 'unicode61'
)`); err != nil {
		ftsReady = false
		return nil
	}
	// 版本 3：Go 版第一次启动时重建一次索引。旧版某些情况下会给同一章
	// 写入多条 FTS 记录，搜索结果会重复；重建后每个章节只有一条。
	version, _ := getSettingDB(d, "fts.version")
	if version == nil || *version != "3" {
		// 索引没建完就不要用 FTS，否则会静默漏结果。
		if err := rebuildFTS(d); err != nil {
			ftsReady = false
			return nil
		}
	}
	ftsReady = true
	return nil
}

// ---------- value helpers ----------

func asString(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case []byte:
		return string(x)
	default:
		return ""
	}
}

func asOptString(v any) *string {
	if v == nil {
		return nil
	}
	s := asString(v)
	return &s
}

func asInt(v any) int64 {
	switch x := v.(type) {
	case int64:
		return x
	case float64:
		return int64(x)
	default:
		return 0
	}
}

func asOptInt(v any) *int64 {
	if v == nil {
		return nil
	}
	n := asInt(v)
	return &n
}

// SQLite 绑定只认 nil / int64 / float64 / string / []byte，指针要先拆开。
func optStringArg(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func optIntArg(p *int64) any {
	if p == nil {
		return nil
	}
	return *p
}

// ---------- books ----------

func listBooks() ([]Book, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(),
		"SELECT id, title, author, language, cover_rel_path, epub_rel_path, collection, imported_at FROM books ORDER BY imported_at DESC")
	if err != nil {
		return nil, err
	}
	out := make([]Book, 0, len(rows.Values))
	for _, row := range rows.Values {
		out = append(out, Book{
			ID:           asString(row[0]),
			Title:        asString(row[1]),
			Author:       asOptString(row[2]),
			Language:     asOptString(row[3]),
			CoverRelPath: asOptString(row[4]),
			EpubRelPath:  asString(row[5]),
			Collection:   asOptString(row[6]),
			ImportedAt:   asInt(row[7]),
		})
	}
	return out, nil
}

func getBook(id string) (*Book, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(),
		"SELECT id, title, author, language, cover_rel_path, epub_rel_path, collection, imported_at FROM books WHERE id = ?", id)
	if err != nil {
		return nil, err
	}
	if len(rows.Values) == 0 {
		return nil, nil
	}
	row := rows.Values[0]
	return &Book{
		ID:           asString(row[0]),
		Title:        asString(row[1]),
		Author:       asOptString(row[2]),
		Language:     asOptString(row[3]),
		CoverRelPath: asOptString(row[4]),
		EpubRelPath:  asString(row[5]),
		Collection:   asOptString(row[6]),
		ImportedAt:   asInt(row[7]),
	}, nil
}

func insertBook(book Book) error {
	d, err := db()
	if err != nil {
		return err
	}
	statement := bookInsertStatement(book)
	_, err = d.Execute(context.Background(), statement.SQL, statement.Args...)
	return err
}

// deleteBook 删除一本书的全部落库数据：书目、正文索引、划线、角色、
// 阅读进度，连同 books/<id>/ 文件目录。书已不存在时幂等返回。
// 引用这本书的摘录卡片保留（摘录是用户资产，只是书内定位会失效）。
func deleteBook(bookID string) error {
	if !isSafeID(bookID) {
		return fmt.Errorf("无效的书籍 ID")
	}
	d, err := db()
	if err != nil {
		return err
	}
	ctx := context.Background()
	stmts := []sqlite.Statement{
		{SQL: "DELETE FROM books WHERE id = ?", Args: []any{bookID}},
		{SQL: "DELETE FROM book_text WHERE book_id = ?", Args: []any{bookID}},
	}
	if ftsReady {
		stmts = append(stmts, sqlite.Statement{
			SQL:  "DELETE FROM book_text_fts WHERE book_id = ?",
			Args: []any{bookID},
		})
	}
	stmts = append(stmts,
		sqlite.Statement{SQL: "DELETE FROM highlights WHERE book_id = ?", Args: []any{bookID}},
		sqlite.Statement{SQL: "DELETE FROM bookmarks WHERE book_id = ?", Args: []any{bookID}},
		sqlite.Statement{SQL: "DELETE FROM characters WHERE book_id = ?", Args: []any{bookID}},
		sqlite.Statement{SQL: "DELETE FROM chat_messages WHERE book_id = ?", Args: []any{bookID}},
		sqlite.Statement{SQL: "DELETE FROM settings WHERE key = ?", Args: []any{readingProgressKey + bookID}},
		// 上次读的书指向它则清掉，避免启动时恢复到不存在的书。
		sqlite.Statement{SQL: "DELETE FROM settings WHERE key = ? AND value = ?", Args: []any{readingLastBookKey, bookID}},
	)
	if _, err := d.Transaction(ctx, stmts); err != nil {
		return err
	}
	return os.RemoveAll(filepath.Join(booksDir, bookID))
}

func bookInsertStatement(book Book) sqlite.Statement {
	return sqlite.Statement{
		SQL:  "INSERT INTO books (id, title, author, language, cover_rel_path, epub_rel_path, collection, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		Args: []any{book.ID, book.Title, optStringArg(book.Author), optStringArg(book.Language), optStringArg(book.CoverRelPath), book.EpubRelPath, optStringArg(book.Collection), book.ImportedAt},
	}
}

// 书籍元数据、正文和搜索索引一起提交，失败时不能留下半本书。
func insertBookWithChapters(book Book, chapters []ChapterRow) error {
	d, err := db()
	if err != nil {
		return err
	}
	statements := append([]sqlite.Statement{bookInsertStatement(book)}, chapterStatements(book.ID, chapters)...)
	_, err = d.Transaction(context.Background(), statements)
	return err
}

func setBookCollection(bookID, collection string) error {
	d, err := db()
	if err != nil {
		return err
	}
	var value any
	if trimmed := strings.TrimSpace(collection); trimmed != "" {
		value = trimmed
	}
	_, err = d.Execute(context.Background(),
		"UPDATE books SET collection = ? WHERE id = ?", value, bookID)
	return err
}

func scanBookRow(row []any) Book {
	return Book{
		ID:           asString(row[0]),
		Title:        asString(row[1]),
		Author:       asOptString(row[2]),
		Language:     asOptString(row[3]),
		CoverRelPath: asOptString(row[4]),
		EpubRelPath:  asString(row[5]),
		Collection:   asOptString(row[6]),
		ImportedAt:   asInt(row[7]),
	}
}

func updateBookMeta(input UpdateBookInput) (*Book, error) {
	if !isSafeID(input.ID) {
		return nil, fmt.Errorf("无效的书籍 ID")
	}
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return nil, fmt.Errorf("书名不能为空")
	}
	d, err := db()
	if err != nil {
		return nil, err
	}
	var author any
	if input.Author != nil {
		if trimmed := strings.TrimSpace(*input.Author); trimmed != "" {
			author = trimmed
		}
	}
	var collection any
	if input.Collection != nil {
		if trimmed := strings.TrimSpace(*input.Collection); trimmed != "" {
			collection = trimmed
		}
	}
	rows, err := d.Query(context.Background(),
		"UPDATE books SET title = ?, author = ?, collection = ? WHERE id = ? RETURNING id, title, author, language, cover_rel_path, epub_rel_path, collection, imported_at",
		title, author, collection, input.ID)
	if err != nil {
		return nil, err
	}
	if len(rows.Values) == 0 {
		return nil, fmt.Errorf("找不到这本书")
	}
	book := scanBookRow(rows.Values[0])
	return &book, nil
}

func setBookCoverPath(bookID string, coverRelPath *string) (*Book, error) {
	if !isSafeID(bookID) {
		return nil, fmt.Errorf("无效的书籍 ID")
	}
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(),
		"UPDATE books SET cover_rel_path = ? WHERE id = ? RETURNING id, title, author, language, cover_rel_path, epub_rel_path, collection, imported_at",
		optStringArg(coverRelPath), bookID)
	if err != nil {
		return nil, err
	}
	if len(rows.Values) == 0 {
		return nil, fmt.Errorf("找不到这本书")
	}
	book := scanBookRow(rows.Values[0])
	return &book, nil
}

// ---------- chapters ----------

type ChapterRow struct {
	SpineIndex int64
	Href       string
	Text       string
}

func insertChapters(bookID string, chapters []ChapterRow) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Transaction(context.Background(), chapterStatements(bookID, chapters))
	return err
}

func chapterStatements(bookID string, chapters []ChapterRow) []sqlite.Statement {
	var batch []sqlite.Statement
	// 重新解析一本书时先清掉旧正文，避免留下目录页之类的旧行。
	batch = append(batch, sqlite.Statement{
		SQL:  "DELETE FROM book_text WHERE book_id = ?",
		Args: []any{bookID},
	})
	if ftsReady {
		batch = append(batch, sqlite.Statement{
			SQL:  "DELETE FROM book_text_fts WHERE book_id = ?",
			Args: []any{bookID},
		})
	}
	for _, ch := range chapters {
		batch = append(batch, sqlite.Statement{
			SQL:  "INSERT INTO book_text (book_id, spine_index, href, text) VALUES (?, ?, ?, ?)",
			Args: []any{bookID, ch.SpineIndex, ch.Href, ch.Text},
		})
		if ftsReady {
			batch = append(batch, sqlite.Statement{
				SQL:  "INSERT INTO book_text_fts (search_text, book_id, spine_index) VALUES (?, ?, ?)",
				Args: []any{searchTextFor(ch.Text), bookID, ch.SpineIndex},
			})
		}
	}
	return batch
}

func chapterText(bookID string, spineIndex int64) (*ChapterText, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(),
		"SELECT spine_index, href, text FROM book_text WHERE book_id = ? AND spine_index = ?", bookID, spineIndex)
	if err != nil {
		return nil, err
	}
	if len(rows.Values) == 0 {
		return nil, nil
	}
	row := rows.Values[0]
	return &ChapterText{
		SpineIndex: asInt(row[0]),
		Href:       asOptString(row[1]),
		Text:       asString(row[2]),
	}, nil
}

// ---------- full-text search ----------

func isWideRune(r rune) bool {
	return (r >= 0x3040 && r <= 0x30FF) || // 日文假名
		(r >= 0x3400 && r <= 0x4DBF) || // CJK 扩展 A
		(r >= 0x4E00 && r <= 0x9FFF) || // CJK 基本区
		(r >= 0xF900 && r <= 0xFAFF) || // CJK 兼容区
		(r >= 0xAC00 && r <= 0xD7AF) || // 韩文音节
		(r >= 0x20000 && r <= 0x2FA1F) // CJK 扩展 B 及以后
}

func isWordRune(r rune) bool {
	return (r >= '0' && r <= '9') ||
		(r >= 'a' && r <= 'z') ||
		(r >= 'A' && r <= 'Z') ||
		(r >= 0x00C0 && r <= 0x024F) // 带变音符号的拉丁字母
}

func flushWord(out *strings.Builder, word *strings.Builder) {
	if word.Len() == 0 {
		return
	}
	out.WriteString(word.String())
	out.WriteByte(' ')
	word.Reset()
}

func flushWideTokens(out *strings.Builder, wide *[]rune) {
	if len(*wide) == 0 {
		return
	}
	// 先放单字，再放二元组：单字查询能命中，二元组之间仍然相邻。
	for _, r := range *wide {
		out.WriteRune(r)
		out.WriteByte(' ')
	}
	if len(*wide) >= 2 {
		for i := 0; i < len(*wide)-1; i++ {
			out.WriteRune((*wide)[i])
			out.WriteRune((*wide)[i+1])
			out.WriteByte(' ')
		}
	}
	*wide = (*wide)[:0]
}

// searchTextFor 把正文变成 FTS5 检索文本：英文按词、CJK 按单字 + 相邻二元组。
func searchTextFor(text string) string {
	var out strings.Builder
	out.Grow(len(text) * 4)
	wide := make([]rune, 0, 64)
	var word strings.Builder
	for _, r := range text {
		switch {
		case isWideRune(r):
			flushWord(&out, &word)
			wide = append(wide, r)
		case isWordRune(r):
			flushWideTokens(&out, &wide)
			word.WriteRune(unicode.ToLower(r))
		default:
			flushWord(&out, &word)
			flushWideTokens(&out, &wide)
		}
	}
	flushWord(&out, &word)
	flushWideTokens(&out, &wide)
	return out.String()
}

func flushQueryPhrase(parts *strings.Builder, wide *[]rune) {
	if len(*wide) == 0 {
		return
	}
	if parts.Len() > 0 {
		parts.WriteByte(' ')
	}
	parts.WriteByte('"')
	if len(*wide) == 1 {
		parts.WriteRune((*wide)[0])
	} else {
		for i := 0; i < len(*wide)-1; i++ {
			if i > 0 {
				parts.WriteByte(' ')
			}
			parts.WriteRune((*wide)[i])
			parts.WriteRune((*wide)[i+1])
		}
	}
	parts.WriteByte('"')
	*wide = (*wide)[:0]
}

// ftsQueryFor 只给纯中文查询生成 FTS 查询；中英混合或英文返回 false，走 instr。
func ftsQueryFor(q string) (string, bool) {
	var parts strings.Builder
	var wide []rune
	sawWide := false
	for _, r := range q {
		switch {
		case isWideRune(r):
			sawWide = true
			wide = append(wide, r)
		case isWordRune(r):
			// 中英混合查询保持原来的子串语义。
			return "", false
		default:
			flushQueryPhrase(&parts, &wide)
		}
	}
	flushQueryPhrase(&parts, &wide)
	if !sawWide {
		return "", false
	}
	trimmed := strings.TrimSpace(parts.String())
	if trimmed == "" {
		return "", false
	}
	return trimmed, true
}

func rebuildFTS(d *sqlite.DB) error {
	ctx := context.Background()
	if _, err := d.Execute(ctx, "DELETE FROM book_text_fts"); err != nil {
		return err
	}
	var batch []sqlite.Statement
	flush := func() error {
		if len(batch) == 0 {
			return nil
		}
		_, err := d.Transaction(ctx, batch)
		batch = batch[:0]
		return err
	}
	// 按 rowid 分页，避免把整库正文一次读进内存。
	lastRowID := int64(0)
	for {
		rows, err := d.Query(ctx,
			"SELECT rowid, book_id, spine_index, text FROM book_text WHERE rowid > ? ORDER BY rowid LIMIT 200", lastRowID)
		if err != nil {
			return err
		}
		if len(rows.Values) == 0 {
			break
		}
		for _, row := range rows.Values {
			lastRowID = asInt(row[0])
			bookID := asString(row[1])
			spineIndex := asInt(row[2])
			text := asString(row[3])
			batch = append(batch, sqlite.Statement{
				SQL:  "INSERT INTO book_text_fts (search_text, book_id, spine_index) VALUES (?, ?, ?)",
				Args: []any{searchTextFor(text), bookID, spineIndex},
			})
			if len(batch) >= 200 {
				if err := flush(); err != nil {
					return err
				}
			}
		}
	}
	if err := flush(); err != nil {
		return err
	}
	return setSettingDB(d, "fts.version", "3")
}

// ---------- highlights ----------

func insertHighlight(h Highlight) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Execute(context.Background(),
		"INSERT INTO highlights (id, book_id, cfi, spine_index, href, char_offset, text, color, created_at, page_label, comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
		h.ID, h.BookID, optStringArg(h.Location.CFI), h.Location.SpineIndex, optStringArg(h.Location.Href), optIntArg(h.Location.CharOffset), h.Text, h.Color, h.CreatedAt, optStringArg(h.Location.PageLabel), optStringArg(h.Comment))
	return err
}

const highlightSelectCols = "id, book_id, cfi, spine_index, href, char_offset, text, color, created_at, page_label, comment"

func scanHighlight(row []any) Highlight {
	h := Highlight{
		ID:     asString(row[0]),
		BookID: asString(row[1]),
		Location: BookLocation{
			BookID:     asString(row[1]),
			CFI:        asOptString(row[2]),
			SpineIndex: asInt(row[3]),
			Href:       asOptString(row[4]),
			CharOffset: asOptInt(row[5]),
		},
		Text:      asString(row[6]),
		Color:     asString(row[7]),
		CreatedAt: asInt(row[8]),
	}
	if len(row) > 9 {
		h.Location.PageLabel = asOptString(row[9])
	}
	if len(row) > 10 {
		h.Comment = asOptString(row[10])
	}
	if h.Color == "" {
		h.Color = "yellow"
	}
	return h
}

func listHighlights(bookID *string) ([]Highlight, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	var rows sqlite.Rows
	if bookID != nil {
		rows, err = d.Query(context.Background(),
			"SELECT "+highlightSelectCols+" FROM highlights WHERE book_id = ? ORDER BY created_at ASC", *bookID)
	} else {
		rows, err = d.Query(context.Background(),
			"SELECT "+highlightSelectCols+" FROM highlights ORDER BY created_at ASC")
	}
	if err != nil {
		return nil, err
	}
	out := make([]Highlight, 0, len(rows.Values))
	for _, row := range rows.Values {
		out = append(out, scanHighlight(row))
	}
	return out, nil
}

func findHighlightByCFI(bookID, cfi string) (*Highlight, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(),
		"SELECT "+highlightSelectCols+" FROM highlights WHERE book_id = ? AND cfi = ? LIMIT 1", bookID, cfi)
	if err != nil {
		return nil, err
	}
	if len(rows.Values) == 0 {
		return nil, nil
	}
	h := scanHighlight(rows.Values[0])
	return &h, nil
}

func deleteHighlight(id string) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Execute(context.Background(), "DELETE FROM highlights WHERE id = ?", id)
	return err
}

func setHighlightColor(id, color string) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Execute(context.Background(), "UPDATE highlights SET color = ? WHERE id = ?", color, id)
	return err
}

const settingAIOriginUndo = "migration.aiCardOriginUndo"

// backfillAICardOrigins 给画布上 kind 为 ai 的旧卡片补 origin。
// 78fe58a 曾按标题把读者笔记标成 ai。那个清除只跑一次，而且只处理画布上
// 明确不是 ai 节点的笔记，不会因为卡片暂时不在画布上就清掉真正的 AI 卡。
func backfillAICardOrigins(d *sqlite.DB) error {
	ctx := context.Background()
	done, err := getSettingDB(d, settingAIOriginUndo)
	if err != nil {
		return err
	}
	needUndo := done == nil || strings.TrimSpace(*done) != "1"

	rows, err := d.Query(ctx, "SELECT nodes_json FROM whiteboards")
	if err != nil {
		return err
	}
	seen := map[string]struct{}{}
	var readerNotes map[string]struct{}
	if needUndo {
		readerNotes = map[string]struct{}{}
	}
	for _, row := range rows.Values {
		raw := strings.TrimSpace(asString(row[0]))
		if raw == "" {
			continue
		}
		var nodes []struct {
			Data struct {
				CardID string `json:"cardId"`
				Kind   string `json:"kind"`
			} `json:"data"`
		}
		if err := json.Unmarshal([]byte(raw), &nodes); err != nil {
			continue
		}
		for _, node := range nodes {
			trimmedID := strings.TrimSpace(node.Data.CardID)
			if trimmedID == "" {
				continue
			}
			if node.Data.Kind == "ai" {
				seen[node.Data.CardID] = struct{}{}
			} else if needUndo {
				readerNotes[trimmedID] = struct{}{}
			}
		}
	}

	var stmts []sqlite.Statement
	for id := range seen {
		stmts = append(stmts, sqlite.Statement{
			SQL:  `UPDATE cards SET origin = 'ai' WHERE id = ? AND (origin IS NULL OR origin = '')`,
			Args: []any{id},
		})
	}
	if needUndo {
		for id := range readerNotes {
			if _, ok := seen[id]; ok {
				continue
			}
			stmts = append(stmts, sqlite.Statement{
				SQL:  `UPDATE cards SET origin = NULL WHERE id = ? AND origin = 'ai' AND title IN ('AI 解释', '问 AI', 'AI 翻译') AND body LIKE '%问：%' AND body LIKE '%答：%'`,
				Args: []any{id},
			})
		}
		stmts = append(stmts, sqlite.Statement{
			SQL: `INSERT INTO settings (key, value) VALUES (?, ?)
ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
			Args: []any{settingAIOriginUndo, "1"},
		})
	}
	if len(stmts) == 0 {
		return nil
	}
	_, err = d.Transaction(ctx, stmts)
	return err
}

// setHighlightComment 更新一条划线的评论；空串视为删除评论。
func setHighlightComment(id, comment string) error {
	d, err := db()
	if err != nil {
		return err
	}
	var arg any
	if trimmed := strings.TrimSpace(comment); trimmed != "" {
		arg = trimmed
	}
	_, err = d.Execute(context.Background(), "UPDATE highlights SET comment = ? WHERE id = ?", arg, id)
	return err
}

// ---------- cards ----------

func upsertCard(card Card) (int64, error) {
	d, err := db()
	if err != nil {
		return 0, err
	}
	var quoteBookID, quoteCFI, quoteHref, quotePage any
	var quoteSpineIndex, quoteCharOffset any
	if loc := card.QuoteLocation; loc != nil {
		quoteBookID = loc.BookID
		quoteCFI = optStringArg(loc.CFI)
		quoteSpineIndex = loc.SpineIndex
		quoteHref = optStringArg(loc.Href)
		quoteCharOffset = optIntArg(loc.CharOffset)
		quotePage = optStringArg(loc.PageLabel)
	}
	rows, err := d.Query(context.Background(),
		`INSERT INTO cards (id, type, title, body, quote, quote_book_id, quote_cfi, quote_spine_index, quote_href, quote_char_offset, quote_page_label, image_rel_path, source_book_id, character_name, origin, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET type = excluded.type, title = excluded.title, body = excluded.body, quote = excluded.quote, quote_book_id = excluded.quote_book_id, quote_cfi = excluded.quote_cfi, quote_spine_index = excluded.quote_spine_index, quote_href = excluded.quote_href, quote_char_offset = excluded.quote_char_offset, quote_page_label = excluded.quote_page_label, image_rel_path = excluded.image_rel_path, source_book_id = excluded.source_book_id, character_name = excluded.character_name, origin = excluded.origin, updated_at = excluded.updated_at
RETURNING created_at`,
		card.ID, card.Type, optStringArg(card.Title), optStringArg(card.Body), optStringArg(card.Quote), quoteBookID, quoteCFI, quoteSpineIndex, quoteHref, quoteCharOffset, quotePage,
		optStringArg(card.ImageRelPath), optStringArg(card.SourceBookID), optStringArg(card.CharacterName), optStringArg(card.Origin), card.CreatedAt, card.UpdatedAt)
	if err != nil {
		return 0, err
	}
	if len(rows.Values) == 0 {
		return card.CreatedAt, nil
	}
	return asInt(rows.Values[0][0]), nil
}

const cardSelectCols = "id, type, title, body, quote, quote_book_id, quote_cfi, quote_spine_index, quote_href, quote_char_offset, image_rel_path, source_book_id, character_name, created_at, updated_at, quote_page_label, origin"

func scanCards(rows sqlite.Rows) []Card {
	out := make([]Card, 0, len(rows.Values))
	for _, row := range rows.Values {
		var loc *BookLocation
		if quoteBook := asOptString(row[5]); quoteBook != nil {
			loc = &BookLocation{
				BookID:     *quoteBook,
				CFI:        asOptString(row[6]),
				SpineIndex: asInt(row[7]),
				Href:       asOptString(row[8]),
				CharOffset: asOptInt(row[9]),
				PageLabel:  asOptString(row[15]),
			}
		}
		out = append(out, Card{
			ID:            asString(row[0]),
			Type:          asString(row[1]),
			Title:         asOptString(row[2]),
			Body:          asOptString(row[3]),
			Quote:         asOptString(row[4]),
			QuoteLocation: loc,
			ImageRelPath:  asOptString(row[10]),
			SourceBookID:  asOptString(row[11]),
			CharacterName: asOptString(row[12]),
			Origin:        asOptString(row[16]),
			CreatedAt:     asInt(row[13]),
			UpdatedAt:     asInt(row[14]),
		})
	}
	return out
}

func listCards() ([]Card, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(),
		"SELECT "+cardSelectCols+" FROM cards ORDER BY created_at ASC")
	if err != nil {
		return nil, err
	}
	return scanCards(rows), nil
}

func listCardsForBook(bookID string) ([]Card, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(),
		"SELECT "+cardSelectCols+" FROM cards WHERE source_book_id = ? OR quote_book_id = ? ORDER BY created_at ASC",
		bookID, bookID)
	if err != nil {
		return nil, err
	}
	return scanCards(rows), nil
}

func deleteCard(id string) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Execute(context.Background(), "DELETE FROM cards WHERE id = ?", id)
	return err
}

// ---------- characters ----------

func upsertCharacter(c Character) (int64, error) {
	d, err := db()
	if err != nil {
		return 0, err
	}
	rows, err := d.Query(context.Background(),
		`INSERT INTO characters (id, book_id, name, description, image_rel_path, created_at)
VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET book_id = excluded.book_id, name = excluded.name, description = excluded.description, image_rel_path = excluded.image_rel_path
RETURNING created_at`,
		c.ID, c.BookID, c.Name, optStringArg(c.Description), optStringArg(c.ImageRelPath), c.CreatedAt)
	if err != nil {
		return 0, err
	}
	if len(rows.Values) == 0 {
		return c.CreatedAt, nil
	}
	return asInt(rows.Values[0][0]), nil
}

func listCharacters(bookID *string) ([]Character, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	var rows sqlite.Rows
	if bookID != nil {
		rows, err = d.Query(context.Background(),
			"SELECT id, book_id, name, description, image_rel_path, created_at FROM characters WHERE book_id = ? ORDER BY created_at ASC", *bookID)
	} else {
		rows, err = d.Query(context.Background(),
			"SELECT id, book_id, name, description, image_rel_path, created_at FROM characters ORDER BY created_at ASC")
	}
	if err != nil {
		return nil, err
	}
	out := make([]Character, 0, len(rows.Values))
	for _, row := range rows.Values {
		out = append(out, Character{
			ID:           asString(row[0]),
			BookID:       asString(row[1]),
			Name:         asString(row[2]),
			Description:  asOptString(row[3]),
			ImageRelPath: asOptString(row[4]),
			CreatedAt:    asInt(row[5]),
		})
	}
	return out, nil
}

func deleteCharacter(id string) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Execute(context.Background(), "DELETE FROM characters WHERE id = ?", id)
	return err
}

// ---------- chat ----------

func insertChatMessage(m ChatMessageRow) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Execute(context.Background(),
		`INSERT INTO chat_messages (id, session_key, book_id, book_title, character_name, role, text, created_at, selection, mode)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		m.ID, m.SessionKey, m.BookID, m.BookTitle, m.CharacterName, m.Role, m.Text, m.CreatedAt,
		optStringArg(m.Selection), optStringArg(m.Mode))
	return err
}

func chatMessagesForSession(sessionKey string) ([]ChatMessageRow, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(),
		"SELECT id, session_key, book_id, book_title, character_name, role, text, created_at, selection, mode FROM chat_messages WHERE session_key = ? ORDER BY created_at ASC, id ASC", sessionKey)
	if err != nil {
		return nil, err
	}
	out := make([]ChatMessageRow, 0, len(rows.Values))
	for _, row := range rows.Values {
		out = append(out, ChatMessageRow{
			ID:            asString(row[0]),
			SessionKey:    asString(row[1]),
			BookID:        asString(row[2]),
			BookTitle:     asString(row[3]),
			CharacterName: asString(row[4]),
			Role:          asString(row[5]),
			Text:          asString(row[6]),
			CreatedAt:     asInt(row[7]),
			Selection:     asOptString(row[8]),
			Mode:          asOptString(row[9]),
		})
	}
	return out, nil
}

func deleteChatSession(sessionKey string) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Execute(context.Background(), "DELETE FROM chat_messages WHERE session_key = ?", sessionKey)
	return err
}

func chatSessionSummary(sessionKey string) (*ChatSessionRow, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(), `
SELECT session_key, book_id, book_title, character_name, text, created_at,
       (SELECT COUNT(*) FROM chat_messages WHERE session_key = ?) AS n,
       selection, mode
FROM chat_messages
WHERE session_key = ?
ORDER BY created_at DESC, id DESC
LIMIT 1`, sessionKey, sessionKey)
	if err != nil {
		return nil, err
	}
	if len(rows.Values) == 0 {
		return nil, nil
	}
	row := rows.Values[0]
	return &ChatSessionRow{
		SessionKey:    asString(row[0]),
		BookID:        asString(row[1]),
		BookTitle:     asString(row[2]),
		CharacterName: asString(row[3]),
		LastText:      asString(row[4]),
		LastAt:        asInt(row[5]),
		MessageCount:  asInt(row[6]),
		Selection:     asOptString(row[7]),
		Mode:          asOptString(row[8]),
	}, nil
}

// chatSessionSummaries 返回每段会话的最新一条和消息数。会话数是有限量级
// （一个人物一段），窗口函数一次取全量比两次查询合并更直白。
func chatSessionSummaries() ([]ChatSessionRow, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(), `
SELECT session_key, book_id, book_title, character_name, text, created_at, n, selection, mode
FROM (
  SELECT
    COUNT(*) OVER (PARTITION BY session_key) AS n,
    ROW_NUMBER() OVER (PARTITION BY session_key ORDER BY created_at DESC, id DESC) AS rn,
    id, session_key, book_id, book_title, character_name, text, created_at, selection, mode
  FROM chat_messages
) latest
WHERE rn = 1
ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	out := make([]ChatSessionRow, 0, len(rows.Values))
	for _, row := range rows.Values {
		out = append(out, ChatSessionRow{
			SessionKey:    asString(row[0]),
			BookID:        asString(row[1]),
			BookTitle:     asString(row[2]),
			CharacterName: asString(row[3]),
			LastText:      asString(row[4]),
			LastAt:        asInt(row[5]),
			MessageCount:  asInt(row[6]),
			Selection:     asOptString(row[7]),
			Mode:          asOptString(row[8]),
		})
	}
	return out, nil
}

// ---------- settings ----------

func getSettingDB(d *sqlite.DB, key string) (*string, error) {
	rows, err := d.Query(context.Background(), "SELECT value FROM settings WHERE key = ?", key)
	if err != nil {
		return nil, err
	}
	if len(rows.Values) == 0 {
		return nil, nil
	}
	value := asString(rows.Values[0][0])
	return &value, nil
}

func setSettingDB(d *sqlite.DB, key, value string) error {
	_, err := d.Execute(context.Background(),
		`INSERT INTO settings (key, value) VALUES (?, ?)
ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}

func getSetting(key string) (*string, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	return getSettingDB(d, key)
}

func setSetting(key, value string) error {
	d, err := db()
	if err != nil {
		return err
	}
	return setSettingDB(d, key, value)
}

func deleteSetting(key string) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Execute(context.Background(), "DELETE FROM settings WHERE key = ?", key)
	return err
}

func getSettings(keys ...string) (map[string]string, error) {
	out := make(map[string]string, len(keys))
	if len(keys) == 0 {
		return out, nil
	}
	d, err := db()
	if err != nil {
		return nil, err
	}
	var placeholders strings.Builder
	args := make([]any, len(keys))
	for i, k := range keys {
		if i > 0 {
			placeholders.WriteByte(',')
		}
		placeholders.WriteByte('?')
		args[i] = k
	}
	rows, err := d.Query(context.Background(),
		"SELECT key, value FROM settings WHERE key IN ("+placeholders.String()+")",
		args...)
	if err != nil {
		return nil, err
	}
	for _, row := range rows.Values {
		out[asString(row[0])] = asString(row[1])
	}
	return out, nil
}

// setOrDeleteSettings 在单事务里批量保存或删除设置（空串表示删除）。
func setOrDeleteSettings(updates map[string]string) error {
	if len(updates) == 0 {
		return nil
	}
	d, err := db()
	if err != nil {
		return err
	}
	stmts := make([]sqlite.Statement, 0, len(updates))
	for k, v := range updates {
		if v == "" {
			stmts = append(stmts, sqlite.Statement{
				SQL:  "DELETE FROM settings WHERE key = ?",
				Args: []any{k},
			})
		} else {
			stmts = append(stmts, sqlite.Statement{
				SQL: `INSERT INTO settings (key, value) VALUES (?, ?)
ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
				Args: []any{k, v},
			})
		}
	}
	_, err = d.Transaction(context.Background(), stmts)
	return err
}

func deleteSessionKeys(likePattern string, exactKeys ...string) error {
	d, err := db()
	if err != nil {
		return err
	}
	stmts := make([]sqlite.Statement, 0, 1+len(exactKeys))
	stmts = append(stmts, sqlite.Statement{
		SQL:  `DELETE FROM settings WHERE key LIKE ? ESCAPE '\'`,
		Args: []any{likePattern},
	})
	for _, k := range exactKeys {
		stmts = append(stmts, sqlite.Statement{
			SQL:  "DELETE FROM settings WHERE key = ?",
			Args: []any{k},
		})
	}
	_, err = d.Transaction(context.Background(), stmts)
	return err
}

// deleteSettingsLike 按 LIKE 模式删除设置；pattern 里的 % _ \ 需要调用方自己转义。
func settingLikeExists(pattern string) bool {
	d, err := db()
	if err != nil {
		return false
	}
	rows, err := d.Query(context.Background(), `SELECT key FROM settings WHERE key LIKE ? ESCAPE '\' LIMIT 1`, pattern)
	return err == nil && len(rows.Values) > 0
}

func deleteSettingsLike(pattern string) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Execute(context.Background(), `DELETE FROM settings WHERE key LIKE ? ESCAPE '\'`, pattern)
	return err
}

// ---------- chapters for AI context ----------

type ChapterRangeRow struct {
	SpineIndex int64
	Href       *string
	Text       string
}

func chapterRows(query string, args ...any) ([]ChapterRangeRow, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(), query, args...)
	if err != nil {
		return nil, err
	}
	out := make([]ChapterRangeRow, 0, len(rows.Values))
	for _, row := range rows.Values {
		out = append(out, ChapterRangeRow{
			SpineIndex: asInt(row[0]),
			Href:       asOptString(row[1]),
			Text:       asString(row[2]),
		})
	}
	return out, nil
}

// chapterAt 是当前 spine 项的全文。spine 项不一定等于目录里的一章。
func chapterAt(bookID string, spineIndex int64) (ChapterRangeRow, bool, error) {
	rows, err := chapterRows(
		"SELECT spine_index, href, text FROM book_text WHERE book_id = ? AND spine_index = ? LIMIT 1",
		bookID, spineIndex)
	if err != nil || len(rows) == 0 {
		return ChapterRangeRow{}, false, err
	}
	return rows[0], true, nil
}

// chaptersBefore 是当前阅读位置之前的章节（不含当前章节）。
func chaptersBefore(bookID string, spineIndex int64) ([]ChapterRangeRow, error) {
	return chapterRows(
		"SELECT spine_index, href, text FROM book_text WHERE book_id = ? AND spine_index < ? ORDER BY spine_index ASC",
		bookID, spineIndex)
}

func allChapters(bookID string) ([]ChapterRangeRow, error) {
	return chapterRows(
		"SELECT spine_index, href, text FROM book_text WHERE book_id = ? ORDER BY spine_index ASC", bookID)
}

// ---------- boards ----------

// extractBoardBookIDs 从画布节点 JSON 中提取去重后的书籍 ID 列表，供书架展示「所在画布」联动。
func extractBoardBookIDs(nodesJSON string) []string {
	trimmed := strings.TrimSpace(nodesJSON)
	if trimmed == "" || trimmed == "[]" || !strings.Contains(trimmed, "bookId") {
		return []string{}
	}
	var raw []struct {
		Type string `json:"type"`
		Data struct {
			BookID string `json:"bookId"`
		} `json:"data"`
	}
	if err := json.Unmarshal([]byte(trimmed), &raw); err != nil {
		return []string{}
	}
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))
	for _, n := range raw {
		if n.Type != "book" {
			continue
		}
		id := strings.TrimSpace(n.Data.BookID)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func listBoards() ([]BoardSummary, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(), "SELECT id, name, folder, updated_at, nodes_json FROM whiteboards ORDER BY updated_at DESC")
	if err != nil {
		return nil, err
	}
	out := make([]BoardSummary, 0, len(rows.Values))
	for _, row := range rows.Values {
		out = append(out, BoardSummary{
			ID:        asString(row[0]),
			Name:      asString(row[1]),
			Folder:    asOptString(row[2]),
			BookIDs:   extractBoardBookIDs(asString(row[4])),
			UpdatedAt: asInt(row[3]),
		})
	}
	return out, nil
}

func setBoardFolder(boardID, folder string) error {
	d, err := db()
	if err != nil {
		return err
	}
	var value any
	if trimmed := strings.TrimSpace(folder); trimmed != "" {
		value = trimmed
	}
	_, err = d.Execute(context.Background(),
		"UPDATE whiteboards SET folder = ? WHERE id = ?", value, boardID)
	return err
}

func getBoard(id string) (*BoardData, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(),
		"SELECT id, name, viewport_json, nodes_json, edges_json, updated_at FROM whiteboards WHERE id = ?", id)
	if err != nil {
		return nil, err
	}
	if len(rows.Values) == 0 {
		return nil, nil
	}
	row := rows.Values[0]
	return &BoardData{
		ID:           asString(row[0]),
		Name:         asString(row[1]),
		ViewportJSON: asString(row[2]),
		NodesJSON:    asString(row[3]),
		EdgesJSON:    asString(row[4]),
		UpdatedAt:    asInt(row[5]),
	}, nil
}

func saveBoard(board BoardData) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Execute(context.Background(),
		`INSERT INTO whiteboards (id, name, viewport_json, nodes_json, edges_json, updated_at)
VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET name = excluded.name, viewport_json = excluded.viewport_json, nodes_json = excluded.nodes_json, edges_json = excluded.edges_json, updated_at = excluded.updated_at`,
		board.ID, board.Name, board.ViewportJSON, board.NodesJSON, board.EdgesJSON, board.UpdatedAt)
	return err
}

func deleteBoard(id string) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Execute(context.Background(), "DELETE FROM whiteboards WHERE id = ?", id)
	return err
}

func renameBoard(id, name string, updatedAt int64) (*BoardSummary, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(context.Background(),
		"UPDATE whiteboards SET name = ?, updated_at = ? WHERE id = ? RETURNING id, name, folder, updated_at, nodes_json",
		name, updatedAt, id)
	if err != nil {
		return nil, err
	}
	if len(rows.Values) == 0 {
		return nil, nil
	}
	row := rows.Values[0]
	return &BoardSummary{
		ID:        asString(row[0]),
		Name:      asString(row[1]),
		Folder:    asOptString(row[2]),
		BookIDs:   extractBoardBookIDs(asString(row[4])),
		UpdatedAt: asInt(row[3]),
	}, nil
}

// ---------- search ----------

type ChapterSearchRow struct {
	BookID     string
	SpineIndex int64
	Href       *string
	Text       string
}

func scanChapterSearchRows(rows sqlite.Rows) []ChapterSearchRow {
	out := make([]ChapterSearchRow, 0, len(rows.Values))
	for _, row := range rows.Values {
		out = append(out, ChapterSearchRow{
			BookID:     asString(row[0]),
			SpineIndex: asInt(row[1]),
			Href:       asOptString(row[2]),
			Text:       asString(row[3]),
		})
	}
	return out
}

func searchChaptersFTS(ftsQuery string, bookID *string) ([]ChapterSearchRow, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	var rows sqlite.Rows
	if bookID != nil {
		rows, err = d.Query(context.Background(), `
SELECT bt.book_id, bt.spine_index, bt.href, bt.text
FROM (
  SELECT DISTINCT book_id, spine_index
  FROM book_text_fts
  WHERE book_text_fts MATCH ? AND book_id = ?
  ORDER BY book_id, spine_index
  LIMIT 200
) f
JOIN book_text bt ON bt.book_id = f.book_id AND bt.spine_index = f.spine_index
ORDER BY bt.book_id, bt.spine_index`, ftsQuery, *bookID)
	} else {
		rows, err = d.Query(context.Background(), `
SELECT bt.book_id, bt.spine_index, bt.href, bt.text
FROM (
  SELECT DISTINCT book_id, spine_index
  FROM book_text_fts
  WHERE book_text_fts MATCH ?
  ORDER BY book_id, spine_index
  LIMIT 200
) f
JOIN book_text bt ON bt.book_id = f.book_id AND bt.spine_index = f.spine_index
ORDER BY bt.book_id, bt.spine_index`, ftsQuery)
	}
	if err != nil {
		return nil, err
	}
	return scanChapterSearchRows(rows), nil
}

func searchChaptersInstr(q string, bookID *string) ([]ChapterSearchRow, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	var rows sqlite.Rows
	if bookID != nil {
		rows, err = d.Query(context.Background(),
			"SELECT book_id, spine_index, href, text FROM book_text WHERE instr(lower(text), lower(?)) > 0 AND book_id = ? ORDER BY book_id, spine_index LIMIT 200", q, *bookID)
	} else {
		rows, err = d.Query(context.Background(),
			"SELECT book_id, spine_index, href, text FROM book_text WHERE instr(lower(text), lower(?)) > 0 ORDER BY book_id, spine_index LIMIT 200", q)
	}
	if err != nil {
		return nil, err
	}
	return scanChapterSearchRows(rows), nil
}

func searchChapters(q string, bookID *string) ([]ChapterSearchRow, error) {
	if ftsReady {
		if ftsQuery, ok := ftsQueryFor(q); ok {
			if rows, err := searchChaptersFTS(ftsQuery, bookID); err == nil {
				return rows, nil
			}
			// FTS 查询失败时退回子串搜索，至少还能搜到。
		}
	}
	return searchChaptersInstr(q, bookID)
}

// ---------- bookmarks & all progress ----------

func listBookmarks(bookID string) ([]Bookmark, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(
		context.Background(),
		"SELECT id, book_id, cfi, spine_index, page_label, excerpt, created_at FROM bookmarks WHERE book_id = ? ORDER BY created_at DESC",
		bookID,
	)
	if err != nil {
		return nil, err
	}
	out := make([]Bookmark, 0, len(rows.Values))
	for _, row := range rows.Values {
		out = append(out, Bookmark{
			ID:         asString(row[0]),
			BookID:     asString(row[1]),
			CFI:        asString(row[2]),
			SpineIndex: asInt(row[3]),
			PageLabel:  asOptString(row[4]),
			Excerpt:    asOptString(row[5]),
			CreatedAt:  asInt(row[6]),
		})
	}
	return out, nil
}

func addBookmark(input SaveBookmarkInput) (Bookmark, error) {
	bookID := strings.TrimSpace(input.BookID)
	cfi := strings.TrimSpace(input.CFI)
	if bookID == "" || cfi == "" {
		return Bookmark{}, fmt.Errorf("书签缺少书籍或页码定位")
	}
	d, err := db()
	if err != nil {
		return Bookmark{}, err
	}
	ctx := context.Background()
	existing, err := d.Query(
		ctx,
		"SELECT id, book_id, cfi, spine_index, page_label, excerpt, created_at FROM bookmarks WHERE book_id = ? AND cfi = ? LIMIT 1",
		bookID, cfi,
	)
	if err != nil {
		return Bookmark{}, err
	}
	if len(existing.Values) > 0 {
		row := existing.Values[0]
		return Bookmark{
			ID:         asString(row[0]),
			BookID:     asString(row[1]),
			CFI:        asString(row[2]),
			SpineIndex: asInt(row[3]),
			PageLabel:  asOptString(row[4]),
			Excerpt:    asOptString(row[5]),
			CreatedAt:  asInt(row[6]),
		}, nil
	}
	bm := Bookmark{
		ID:         newID("bm"),
		BookID:     bookID,
		CFI:        cfi,
		SpineIndex: input.SpineIndex,
		PageLabel:  input.PageLabel,
		Excerpt:    input.Excerpt,
		CreatedAt:  nowSeconds(),
	}
	if _, err := d.Execute(
		ctx,
		"INSERT INTO bookmarks (id, book_id, cfi, spine_index, page_label, excerpt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		bm.ID, bm.BookID, bm.CFI, bm.SpineIndex, optStringArg(bm.PageLabel), optStringArg(bm.Excerpt), bm.CreatedAt,
	); err != nil {
		return Bookmark{}, err
	}
	return bm, nil
}

func deleteBookmark(id string) error {
	d, err := db()
	if err != nil {
		return err
	}
	_, err = d.Execute(context.Background(), "DELETE FROM bookmarks WHERE id = ?", id)
	return err
}

func listAllBookProgress() ([]BookProgress, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(
		context.Background(),
		"SELECT key, value FROM settings WHERE key >= ? AND key < ?",
		readingProgressKey,
		"reading.progress/",
	)
	if err != nil {
		return nil, err
	}
	out := make([]BookProgress, 0, len(rows.Values))
	for _, row := range rows.Values {
		key := asString(row[0])
		if !strings.HasPrefix(key, readingProgressKey) {
			continue
		}
		bookID := strings.TrimPrefix(key, readingProgressKey)
		if bookID == "" {
			continue
		}
		var p BookProgress
		if err := json.Unmarshal([]byte(asString(row[1])), &p); err != nil {
			continue
		}
		p.BookID = bookID
		out = append(out, p)
	}
	return out, nil
}
