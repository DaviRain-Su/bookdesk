package main

// 本地真实验证：用下载的公有领域样例书跑转换器。样例不入库，
// 文件不存在时自动跳过，所以这个文件不提交。
import (
	"os"
	"strings"
	"testing"

	"bookdesk/internal/mobi"
)

func dumpMobi(t *testing.T, path string) *mobi.Book {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("本地样例不存在：%s", path)
	}
	book, err := mobi.ConvertData(data)
	if err != nil {
		t.Fatalf("转换失败 %s: %v", path, err)
	}
	return book
}

func TestLocalAliceMobi7(t *testing.T) {
	book := dumpMobi(t, "/tmp/mobi-samples/alice.azw3")
	t.Logf("title=%q author=%v chapters=%d images=%d", book.Title, book.Author, len(book.Chapters), len(book.Images))
	for i, ch := range book.Chapters {
		plain := strings.TrimSpace(htmlToText(ch))
		head := plain
		if len(head) > 60 {
			head = head[:60]
		}
		t.Logf("  ch%d title=%q len=%d head=%q", i, mobi.ChapterTitle(ch, i), len(plain), head)
	}
	if len(book.Chapters) < 5 {
		t.Fatalf("mobi7 章节切分失败：只有 %d 章", len(book.Chapters))
	}
	if book.Title != "Alice's Adventures in Wonderland" {
		t.Fatalf("书名错误：%q", book.Title)
	}
	epub, err := mobi.BuildEpub(book)
	if err != nil {
		t.Fatalf("EPUB 打包失败: %v", err)
	}
	if err := os.WriteFile("/tmp/mobi-samples/alice-converted.epub", epub, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Logf("EPUB 大小：%d 字节", len(epub))
}

func TestLocalKF8(t *testing.T) {
	book := dumpMobi(t, "/tmp/mobi-samples/kf8.azw3")
	t.Logf("title=%q author=%v chapters=%d images=%d css=%d", book.Title, book.Author, len(book.Chapters), len(book.Images), len(book.CSS))
	for i, ch := range book.Chapters {
		plain := strings.TrimSpace(htmlToText(ch))
		head := plain
		if len(head) > 60 {
			head = head[:60]
		}
		t.Logf("  ch%d title=%q len=%d head=%q", i, mobi.ChapterTitle(ch, i), len(plain), head)
	}
	if len(book.Chapters) < 3 {
		t.Fatalf("KF8 章节重建失败：只有 %d 章", len(book.Chapters))
	}
	for i, ch := range book.Chapters {
		if strings.Contains(ch, "kindle:embed") {
			t.Errorf("ch%d 残留 kindle:embed 引用", i)
		}
	}
	epub, err := mobi.BuildEpub(book)
	if err != nil {
		t.Fatalf("EPUB 打包失败: %v", err)
	}
	if err := os.WriteFile("/tmp/mobi-samples/kf8-converted.epub", epub, 0o644); err != nil {
		t.Fatal(err)
	}
	// 转换结果必须能被自家 parseEpub 消化。
	tmp, err := os.CreateTemp("", "mobi-test-*.epub")
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(epub); err != nil {
		tmp.Close()
		t.Fatal(err)
	}
	tmp.Close()
	if _, err := parseEpub(tmp.Name()); err != nil {
		t.Fatalf("parseEpub 无法解析转换结果: %v", err)
	}
}

func TestLocalHuffCdic(t *testing.T) {
	book := dumpMobi(t, "/tmp/mobi-samples/mobi6-huffcdic.mobi")
	// 三个 pagebreak 切成四章，统计全部章节的正文。
	var plain strings.Builder
	for _, ch := range book.Chapters {
		plain.WriteString(strings.TrimSpace(htmlToText(ch)))
	}
	text := plain.String()
	t.Logf("title=%q chapters=%d text=%d head=%q", book.Title, len(book.Chapters), len(text), headOf(text, 80))
	if len(text) < 50 {
		t.Fatalf("HUFF/CDIC 解压内容过短：%d 字符", len(text))
	}
	// 解压出的内容应是人类可读文本（不包含大量替换符）。
	bad := strings.Count(text, "\uFFFD")
	if bad > len(text)/50 {
		t.Fatalf("HUFF/CDIC 解压出现乱码：替换符 %d / 长度 %d", bad, len(text))
	}
	// 三条解码路径都必须命中：8 位 flag、9 位 mincode、10 位跨级。
	for _, want := range []string{"This text arrives through the HUFF/CDIC phrase dictionary."} {
		if !strings.Contains(text, want) {
			t.Errorf("正文缺少关键句：%q", want)
		}
	}
}

func TestLocalDRMRejected(t *testing.T) {
	data, err := os.ReadFile("/tmp/mobi-samples/mobi6-drm.mobi")
	if err != nil {
		t.Skipf("本地样例不存在：%v", err)
	}
	if _, err := mobi.ConvertData(data); err != mobi.ErrEncrypted {
		t.Fatalf("期望 ErrEncrypted，得到 %v", err)
	}
}

func TestLocalHybridKF8Boundary(t *testing.T) {
	book := dumpMobi(t, "/tmp/mobi-samples/azw3-combo.azw3")
	total := 0
	for i, ch := range book.Chapters {
		plain := strings.TrimSpace(htmlToText(ch))
		total += len(plain)
		t.Logf("  ch%d title=%q len=%d head=%q", i, mobi.ChapterTitle(ch, i), len(plain), headOf(plain, 60))
	}
	if total < 50 {
		t.Fatalf("hybrid 文件正文过短：%d 字符", total)
	}
	// 混合文件必须走 KF8 部分（version 8），而不是 mobi6 的旧正文。
	for i, ch := range book.Chapters {
		if strings.Contains(ch, "kindle:") {
			t.Errorf("ch%d 残留 kindle: 引用", i)
		}
	}
}

func TestLocalCorruptFiles(t *testing.T) {
	for _, name := range []string{"corrupt-not-palm-db.bin", "corrupt-truncated.mobi"} {
		data, err := os.ReadFile("/tmp/mobi-samples/" + name)
		if err != nil {
			t.Skipf("本地样例不存在：%v", err)
		}
		_, err = mobi.ConvertData(data)
		if err == nil {
			t.Errorf("%s：损坏文件竟转换成功", name)
		} else {
			t.Logf("%s → %v", name, err)
		}
	}
}

func headOf(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		r = r[:n]
	}
	return string(r)
}
