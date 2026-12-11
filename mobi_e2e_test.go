package main

// 真实 z-lib 文件的端到端导入/删除验证：隔离数据库（t.TempDir），
// 文件不存在时跳过。
import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"bookdesk/internal/mobi"
)

const snowballPath = "/Users/davirian/Downloads/滚雪球  巴菲特和他的财富人生 (纪念版) = The Snowball Warren Buffett and the Business of Life ([美] 艾丽斯・施罗德 (Alice Schroeder) 著  覃扬眉, 丁颖颖 etc.) (z-library.sk, 1lib.sk, z-lib.sk).azw3"

func setupMobiE2E(t *testing.T) {
	t.Helper()
	resetTestDB()
	userDataDir = t.TempDir()
	booksDir = userDataDir + "/books"
	imagesDir = userDataDir + "/images"
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatal(err)
	}
}

func TestImportMobiEndToEnd(t *testing.T) {
	setupMobiE2E(t)
	if _, err := os.Stat(snowballPath); err != nil {
		t.Skipf("本机样例不存在: %v", err)
	}

	// 滚雪球（坐标表烂掉的 KF8）：导入落库后章节必须是完整文档。
	book, err := importOne(snowballPath)
	if err != nil {
		t.Fatalf("滚雪球导入失败: %v", err)
	}
	if book.Title != "滚雪球：巴菲特和他的财富人生（套装共2册）" {
		t.Errorf("书名 = %q", book.Title)
	}
	if book.CoverRelPath == nil {
		t.Error("封面缺失")
	}
	rows, err := allChapters(book.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) < 80 {
		t.Fatalf("滚雪球章节数 = %d，期望 ≥ 80", len(rows))
	}
	bad := 0
	for _, ch := range rows {
		if ch.SpineIndex == 0 {
			continue // 扉页没有标题
		}
		title := mobi.ChapterTitle(ch.Text, int(ch.SpineIndex))
		for _, frag := range []string{"ersion=", "ding=", "g=\"UTF", "ss=\"calibre"} {
			if strings.HasPrefix(title, frag) {
				bad++
			}
		}
	}
	if bad > 0 {
		t.Errorf("有 %d 个章节标题是残片", bad)
	}
	// 正文第一页必须是完整句子开头（新代码特征），不能是句中残片。
	ch, err := chapterText(book.ID, 7)
	if err != nil || ch == nil {
		t.Fatalf("chapterText: %v", err)
	}
	if got := strings.TrimSpace(ch.Text); !strings.HasPrefix(got, "<") && !strings.Contains(got, "不作逢迎") {
		t.Errorf("章 7 正文可疑: %q", cut(got, 80))
	}

	// 背叛（mobi7 标题段落结构）：h1 切章后必须多章。
	b, err := importOne("/Users/davirian/Downloads/背叛 (豆豆) (z-library.sk, 1lib.sk, z-lib.sk).mobi")
	if err != nil {
		t.Fatalf("背叛导入失败: %v", err)
	}
	rows2, err := allChapters(b.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows2) < 5 {
		t.Fatalf("背叛章节数 = %d，期望 ≥ 5", len(rows2))
	}

	books, err := listBooks()
	if err != nil {
		t.Fatal(err)
	}
	if len(books) != 2 {
		t.Fatalf("书架应有 2 本，实际 %d", len(books))
	}
}

func TestDeleteBookCleansEverything(t *testing.T) {
	setupMobiE2E(t)

	data, err := os.ReadFile("/Users/davirian/Downloads/背叛 (豆豆) (z-library.sk, 1lib.sk, z-lib.sk).mobi")
	if err != nil {
		t.Skipf("样例不存在: %v", err)
	}
	tmp, err := os.CreateTemp("", "mobi-e2e-*.mobi")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tmp.Write(data); err != nil {
		t.Fatal(err)
	}
	tmp.Close()
	defer os.Remove(tmp.Name())

	book, err := importOne(tmp.Name())
	if err != nil {
		t.Fatalf("导入失败: %v", err)
	}
	// 划一条线 + 存进度 + 设为上次阅读。
	if err := insertHighlight(Highlight{
		ID:        "hl-1",
		BookID:    book.ID,
		Text:      "示例划线",
		Color:     "yellow",
		CreatedAt: 1,
	}); err != nil {
		t.Fatal(err)
	}
	if err := (Reading{}).SaveProgress(context.Background(), BookProgress{
		BookID:     book.ID,
		CFI:        "epubcfi(/6/2!/4/2)",
		SpineIndex: 1,
		Percent:    0.5,
		Chapter:    "第一章",
	}); err != nil {
		t.Fatal(err)
	}
	if err := setSetting(readingLastBookKey, book.ID); err != nil {
		t.Fatal(err)
	}

	if err := deleteBook(book.ID); err != nil {
		t.Fatalf("删除失败: %v", err)
	}

	ctx := context.Background()
	for _, table := range []string{"books", "book_text", "highlights"} {
		rows, err := database.Query(ctx, "SELECT COUNT(*) FROM "+table)
		if err != nil {
			t.Fatal(err)
		}
		if n := asInt(rows.Values[0][0]); n != 0 {
			t.Errorf("%s 还有 %d 行未清理", table, n)
		}
	}
	rows, err := database.Query(ctx, "SELECT COUNT(*) FROM book_text_fts")
	if err == nil && asInt(rows.Values[0][0]) != 0 {
		t.Error("book_text_fts 未清理")
	}
	if p, err := (Reading{}).GetProgress(ctx, book.ID); err != nil || p != nil {
		t.Errorf("进度未清理: %v %v", p, err)
	}
	if last, err := getSetting(readingLastBookKey); err != nil || (last != nil && *last == book.ID) {
		t.Errorf("reading.last_book 未清理: %v", last)
	}
	if _, err := os.Stat(booksDir + "/" + book.ID); !os.IsNotExist(err) {
		t.Error("books/<id> 目录未删除")
	}
	// 幂等：再删一次不报错。
	if err := deleteBook(book.ID); err != nil {
		t.Errorf("重复删除报错: %v", err)
	}
}

func cut(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

// TestImportOneMobiEndToEnd 验证 internal/mobi 产出的 EPUB 可被根包 parseEpub 完整读回。
func TestImportOneMobiEndToEnd(t *testing.T) {
	epubBytes, err := mobi.BuildEpub(&mobi.Book{
		Title:    "端到端书",
		Chapters: []string{"<p>唯一一章</p>", "<p>另一章</p>"},
	})
	if err != nil {
		t.Fatalf("mobi.BuildEpub 失败：%v", err)
	}
	epubPath := filepath.Join(t.TempDir(), "converted.epub")
	if err := os.WriteFile(epubPath, epubBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	parsed, err := parseEpub(epubPath)
	if err != nil {
		t.Fatalf("parseEpub 失败：%v", err)
	}
	if parsed.Title != "端到端书" {
		t.Errorf("parseEpub 书名 = %q", parsed.Title)
	}
	if len(parsed.Chapters) != 2 {
		t.Fatalf("parseEpub 章节数 = %d, want 2", len(parsed.Chapters))
	}
	if !strings.Contains(parsed.Chapters[0].Text, "唯一一章") {
		t.Errorf("章节文本缺失：%q", parsed.Chapters[0].Text)
	}
}
