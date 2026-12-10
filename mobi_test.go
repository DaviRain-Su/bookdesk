package main

import (
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// ---------------------------------------------------------------------------
// 合成 fixture 构造

func buildTestPDB(records [][]byte) []byte {
	var buf bytes.Buffer
	header := make([]byte, 78)
	copy(header[60:], "BOOKMOBI")
	binary.BigEndian.PutUint16(header[76:], uint16(len(records)))
	buf.Write(header)
	offset := 78 + len(records)*8
	for _, rec := range records {
		var e [8]byte
		binary.BigEndian.PutUint32(e[:4], uint32(offset))
		buf.Write(e[:])
		offset += len(rec)
	}
	for _, rec := range records {
		buf.Write(rec)
	}
	return buf.Bytes()
}

func putU32(b []byte, off int, v uint32) { binary.BigEndian.PutUint32(b[off:], v) }
func putU16(b []byte, off int, v uint16) { binary.BigEndian.PutUint16(b[off:], v) }

func appendExthTag(out *bytes.Buffer, tag uint32, data []byte) {
	var head [8]byte
	putU32(head[:4], 0, tag)
	putU32(head[:], 4, uint32(8+len(data)))
	out.Write(head[:])
	out.Write(data)
}

func buildTestExth(tags ...struct {
	tag  uint32
	data []byte
},
) []byte {
	var body bytes.Buffer
	for _, t := range tags {
		appendExthTag(&body, t.tag, t.data)
	}
	head := make([]byte, 12)
	copy(head, "EXTH")
	putU32(head[4:], 0, uint32(12+body.Len()))
	putU32(head[8:], 0, uint32(len(tags)))
	return append(head, body.Bytes()...)
}

// buildTestRecord0 构造 PalmDOC + MOBI + EXTH 头。kf8 时写入 FDST/INDX 指针。
func buildTestRecord0(opts struct {
	compression uint32
	textLen     int
	recCount    int
	encryption  uint32
	version     uint32
	encoding    uint32
	firstImage  uint32
	fullName    string
	exth        []byte
	extraFlags  uint16
	fdstIdx     uint32
	fdstCount   uint32
	skelIdx     uint32
	fragIdx     uint32
},
) []byte {
	rec := make([]byte, 296+len(opts.exth)+len(opts.fullName))
	putU16(rec, 0, uint16(opts.compression))
	putU32(rec, 4, uint32(opts.textLen))
	putU16(rec, 8, uint16(opts.recCount))
	putU16(rec, 10, 4096)
	putU16(rec, 12, uint16(opts.encryption))
	copy(rec[16:], "MOBI")
	// KF8 文件的 MOBI 头长度是 0x108（skeleton/fragment 字段在 0xF8-0x100）；
	// mobi6 用 0xE8。
	hdrLen := 0xE8
	if opts.version == 8 {
		hdrLen = 0x108
	}
	putU32(rec, 20, uint32(hdrLen))
	putU32(rec, 24, 2) // mobi type
	putU32(rec, 28, opts.encoding)
	putU32(rec, 36, opts.version)
	// full name 存在 record 0 末尾（EXTH 之后）。
	nameOff := 16 + hdrLen + len(opts.exth)
	putU32(rec, 84, uint32(nameOff))
	putU32(rec, 88, uint32(len(opts.fullName)))
	putU32(rec, 108, opts.firstImage)
	putU32(rec, 128, 0x40) // EXTH flags：EXTH 存在
	putU16(rec, 242, opts.extraFlags)
	if opts.version == 8 {
		putU32(rec, 192, opts.fdstIdx)
		putU32(rec, 196, opts.fdstCount)
		putU32(rec, 244, 0xFFFFFFFF) // ncx
		putU32(rec, 248, opts.fragIdx)
		putU32(rec, 252, opts.skelIdx)
	}
	var out bytes.Buffer
	out.Write(rec[:16+hdrLen])
	out.Write(opts.exth)
	out.WriteString(opts.fullName)
	return out.Bytes()
}

func encodeVWI(val uint32) []byte {
	var raw []byte
	for {
		b := byte(val & 0x7f)
		val >>= 7
		if val == 0 {
			raw = append([]byte{b | 0x80}, raw...)
			break
		}
		raw = append([]byte{b}, raw...)
	}
	return raw
}

func appendVWI(out *bytes.Buffer, val uint32) { out.Write(encodeVWI(val)) }

// buildTestIndx 构造一个 INDX 组（主头 + 条目段 + CTOC），entries 的
// tag 数据由 tagData 直接给出（已编码）。
func buildTestIndx(controlBytes byte, tagx []byte, entries []struct {
	text    string
	tagData []byte
}, ctoc string,
) [][]byte {
	// 条目段：连续条目 + IDXT 位置表。
	var entryBytes bytes.Buffer
	positions := make([]int, len(entries))
	for i, e := range entries {
		positions[i] = entryBytes.Len()
		entryBytes.WriteByte(byte(len(e.text)))
		entryBytes.WriteString(e.text)
		entryBytes.Write(e.tagData)
	}
	idxtPos := 192 + entryBytes.Len()
	var entryRec bytes.Buffer
	// 重新整理：INDX 头从偏移 4 起 13 个 u32。
	head := make([]byte, 56)
	copy(head, "INDX")
	putU32(head, 4, 192)
	putU32(head, 20, uint32(idxtPos))
	putU32(head, 24, uint32(len(entries)))
	putU32(head, 28, 0xFDE9)
	entryRec.Write(head[:56])
	// 条目区从 192 开始。
	pad := 192 - entryRec.Len()
	entryRec.Write(bytes.Repeat([]byte{0}, pad))
	entryRec.Write(entryBytes.Bytes())
	entryRec.WriteString("IDXT")
	for _, p := range positions {
		var v [2]byte
		putU16(v[:], 0, uint16(192+p))
		entryRec.Write(v[:])
	}
	// 尾部补齐到偶数并写满。
	for entryRec.Len()%4 != 0 {
		entryRec.WriteByte(0)
	}

	// 主头：TAGX 附在 192 字节头之后。
	mainHead := make([]byte, 56)
	copy(mainHead, "INDX")
	putU32(mainHead, 4, 192)
	putU32(mainHead, 24, 1) // 1 个条目段
	putU32(mainHead, 28, 0xFDE9)
	putU32(mainHead, 52, boolToInt(ctoc != "")) // nctoc
	var mainRec bytes.Buffer
	mainRec.Write(mainHead[:56])
	mainRec.Write(bytes.Repeat([]byte{0}, 192-56))
	mainRec.Write(tagx)
	out := [][]byte{mainRec.Bytes(), entryRec.Bytes()}
	if ctoc != "" {
		var ctocRec bytes.Buffer
		ctocRec.WriteString(ctoc)
		ctocRec.WriteByte(0)
		out = append(out, ctocRec.Bytes())
	}
	return out
}

func boolToInt(b bool) uint32 {
	if b {
		return 1
	}
	return 0
}

// buildTagx 构造 TAGX 表。
func buildTagx(controlBytes int, tags []mobiTagSpec) []byte {
	firstEntry := 12 + len(tags)*4
	out := make([]byte, firstEntry)
	copy(out, "TAGX")
	putU32(out, 4, uint32(firstEntry))
	putU32(out, 8, uint32(controlBytes))
	for i, t := range tags {
		out[12+i*4] = byte(t.tag)
		out[12+i*4+1] = byte(t.valuesPerEntry)
		out[12+i*4+2] = byte(t.mask)
		out[12+i*4+3] = byte(t.endFlag)
	}
	return out
}

// ---------------------------------------------------------------------------
// PalmDOC 与 trailing bytes

func TestPalmDocDecompress(t *testing.T) {
	// 第二个 "Hello " 用回引（dist=6, len=6）。
	comp := []byte("Hello ")
	comp = append(comp, 0x80|0x00, (6<<3)|(6-3)) // pair: dist=6 len=6
	got := string(palmDocDecompress(comp))
	if got != "Hello Hello " {
		t.Fatalf("PalmDOC 解压错误：%q", got)
	}
	// 高位字节对：0xc3 输出空格 + (0xc3^0x80)='C'，后跟字面 'A'。
	if got := string(palmDocDecompress([]byte{0xc3, 0x41})); got != " CA" {
		t.Fatalf("space+char 解压错误：%q", got)
	}
	if got := string(palmDocDecompress([]byte{0x00})); got != "\x00" {
		t.Fatalf("literal NUL 解压错误：%q", got)
	}
}

func TestMobiTrailingSize(t *testing.T) {
	// bit1（0x2）置位：末尾是 varlen(3) + 3 字节数据。
	rec := append([]byte("body"), 0xde, 0xad, 0xbe, 0x83)
	if got := mobiTrailingSize(rec, 0x2); got != 4 {
		t.Fatalf("trailing size = %d, want 4", got)
	}
	// bit0（multibyte）：最后一个字节低两位 + 1。
	rec2 := append([]byte("body"), 0x02)
	if got := mobiTrailingSize(rec2, 0x1); got != 3 {
		t.Fatalf("multibyte size = %d, want 3", got)
	}
	// 两个 trailing entry：高位 flag 的 entry 更靠近记录末尾，
	// 每个 entry 是「数据在前，varlen 在后」。
	//   bit2 entry：2 字节数据 + varlen(2)
	//   bit1 entry：3 字节数据 + varlen(3)
	rec3 := append([]byte("body"),
		'x', 'y', 'z', 0x83, // bit1 entry
		'p', 'q', 0x82, // bit2 entry（更靠末尾，先剥）
	)
	if got := mobiTrailingSize(rec3, 0x6); got != 7 {
		t.Fatalf("double entry size = %d, want 7", got)
	}
}

// ---------------------------------------------------------------------------
// mobi6 端到端

func TestConvertMobi7Fixture(t *testing.T) {
	// filepos 指向第二章正文（pagebreak 之后）在全文里的字节起点。
	pre := "<html><head><guide></guide></head><body><p>第一章开头</p><mbp:pagebreak/>"
	ch2Start := len(pre)
	html := pre +
		"<p>第二章内容<img recindex=\"00001\"/></p><mbp:pagebreak/>" +
		"<p>第三章</p><a filepos=" + itoa(ch2Start) + ">跳转第二章</a></body></html>"

	textBytes := []byte(html)
	fakePNG := append([]byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}, 1, 2, 3, 4)

	// 文本记录尾部带一个 trailing entry（varlen 5 + 5 字节）。
	textRecord := append(append([]byte{}, textBytes...), 'j', 'u', 'n', 'k', 'x', 0x85)

	exth := buildTestExth(
		struct {
			tag  uint32
			data []byte
		}{tag: 100, data: []byte("刘慈欣")},
		struct {
			tag  uint32
			data []byte
		}{tag: 524, data: []byte("zh")},
	)
	rec0 := buildTestRecord0(struct {
		compression uint32
		textLen     int
		recCount    int
		encryption  uint32
		version     uint32
		encoding    uint32
		firstImage  uint32
		fullName    string
		exth        []byte
		extraFlags  uint16
		fdstIdx     uint32
		fdstCount   uint32
		skelIdx     uint32
		fragIdx     uint32
	}{
		compression: 1,
		textLen:     len(textBytes),
		recCount:    1,
		encoding:    65001,
		version:     6,
		firstImage:  2,
		fullName:    "合成 MOBI 书",
		exth:        exth,
		extraFlags:  0x2,
	})
	records := [][]byte{rec0, textRecord, fakePNG}
	data := buildTestPDB(records)

	book, err := convertMobiData(data)
	if err != nil {
		t.Fatalf("转换失败：%v", err)
	}
	if book.title != "合成 MOBI 书" {
		t.Errorf("书名 = %q", book.title)
	}
	if book.author == nil || *book.author != "刘慈欣" {
		t.Errorf("作者 = %v", book.author)
	}
	if book.language == nil || *book.language != "zh" {
		t.Errorf("语言 = %v", book.language)
	}
	if len(book.chapters) != 3 {
		t.Fatalf("章节数 = %d, want 3", len(book.chapters))
	}
	if img, ok := book.images[0]; !ok || img.ext != "png" {
		t.Fatalf("封面图资源缺失：%v", book.images)
	}
	if !strings.Contains(book.chapters[1], `src="images/000001.png"`) {
		t.Errorf("recindex 未替换：%s", book.chapters[1])
	}
	if !strings.Contains(book.chapters[2], `href="chap0002.html"`) {
		t.Errorf("filepos 未映射到第二章：%s", book.chapters[2])
	}
	// 打包时剥除 head（含 guide）。
	if body := cleanChapterBody(book.chapters[0]); strings.Contains(body, "guide") {
		t.Errorf("guide 未剥除：%s", body)
	}
	if book.cover == nil {
		t.Error("封面缺失")
	}
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for v > 0 {
		i--
		b[i] = byte('0' + v%10)
		v /= 10
	}
	return string(b[i:])
}

// ---------------------------------------------------------------------------
// KF8 端到端：skeleton/fragment 重建 + FDST CSS + kindle:embed

func TestConvertKF8Fixture(t *testing.T) {
	// 正文由两个骨架 + 一个碎片组成：
	//  [0, 60)   章 A 骨架，碎片插到骨架偏移 30
	//  [60, 82)  碎片
	//  [82, 112) 章 B 骨架
	//  [112, …)  CSS flow 段
	skeletonA := "<html><head><title>甲章</title></head><body><p>开头</p><p>" // 恰 60 字节
	for len(skeletonA) < 60 {
		skeletonA += "x"
	}
	fragment := "碎片正文内容，二十二字节。....." // 22 字节（UTF-8）
	for len(fragment) < 22 {
		fragment += "."
	}
	skeletonB := "<html><head><title>乙章</title></head><body><p>结尾</p></body></html>" // 30 字节
	for len(skeletonB) < 30 {
		skeletonB += "y"
	}
	css := "body { color: red; }"
	text := skeletonA + fragment + skeletonB + css

	fakePNG := append([]byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}, 9, 9)

	rec0 := buildTestRecord0(struct {
		compression uint32
		textLen     int
		recCount    int
		encryption  uint32
		version     uint32
		encoding    uint32
		firstImage  uint32
		fullName    string
		exth        []byte
		extraFlags  uint16
		fdstIdx     uint32
		fdstCount   uint32
		skelIdx     uint32
		fragIdx     uint32
	}{
		compression: 1,
		textLen:     len(text),
		recCount:    1,
		encoding:    65001,
		version:     8,
		firstImage:  2,
		fullName:    "合成 KF8 书",
		exth:        buildTestExth(),
		extraFlags:  0,
		fdstIdx:     4,
		fdstCount:   2,
		skelIdx:     5,
		fragIdx:     7,
	})

	// FDST：段 0 = 正文，段 1 = CSS。
	fdst := make([]byte, 12+2*8)
	copy(fdst, "FDST")
	putU32(fdst, 8, 2)
	putU32(fdst, 12, 0)
	putU32(fdst, 16, uint32(len(skeletonA)+len(fragment)+len(skeletonB)))
	putU32(fdst, 20, uint32(len(skeletonA)+len(fragment)+len(skeletonB)))
	putU32(fdst, 24, uint32(len(text)))

	// skeleton INDX：章 A（1 碎片）、章 B（0 碎片）。
	skelTagx := buildTagx(1, []mobiTagSpec{
		{tag: 1, valuesPerEntry: 1, mask: 0x1},
		{tag: 6, valuesPerEntry: 2, mask: 0x2},
	})
	mkSkelEntry := func(fragCnt uint32, start, length int) []byte {
		var b bytes.Buffer
		b.WriteByte(0x03) // control byte：tag1 + tag6
		appendVWI(&b, fragCnt)
		appendVWI(&b, uint32(start))
		appendVWI(&b, uint32(length))
		return b.Bytes()
	}
	skelEntries := []struct {
		text    string
		tagData []byte
	}{
		{text: "0", tagData: mkSkelEntry(1, 0, len(skeletonA))},
		{text: "1", tagData: mkSkelEntry(0, len(skeletonA)+len(fragment), len(skeletonB))},
	}

	// fragment INDX：一个碎片，插到章 A 偏移 30，长度 22。
	fragTagx := buildTagx(1, []mobiTagSpec{
		{tag: 2, valuesPerEntry: 1, mask: 0x1},
		{tag: 3, valuesPerEntry: 1, mask: 0x2},
		{tag: 4, valuesPerEntry: 1, mask: 0x4},
		{tag: 6, valuesPerEntry: 2, mask: 0x8},
	})
	var fragTag bytes.Buffer
	fragTag.WriteByte(0x0F) // control byte：tag2 + tag3 + tag4 + tag6
	appendVWI(&fragTag, 0)  // ctoc offset
	appendVWI(&fragTag, 0)  // filenum
	appendVWI(&fragTag, 0)  // seqnum
	appendVWI(&fragTag, uint32(len(skeletonA)))
	appendVWI(&fragTag, uint32(len(fragment)))
	fragEntries := []struct {
		text    string
		tagData []byte
	}{
		{text: "30", tagData: fragTag.Bytes()},
	}

	skelRecs := buildTestIndx(1, skelTagx, skelEntries, "")
	fragRecs := buildTestIndx(1, fragTagx, fragEntries, "<p aid=\"f000\">")

	records := [][]byte{
		rec0,
		[]byte(text),
		fakePNG,
		[]byte("RESC dummy"),
		fdst,
		skelRecs[0], skelRecs[1],
		fragRecs[0], fragRecs[1], fragRecs[2],
	}
	// record0 里的索引号：skelIdx=5（records[5] 主头），fragIdx=7。
	data := buildTestPDB(records)

	book, err := convertMobiData(data)
	if err != nil {
		t.Fatalf("转换失败：%v", err)
	}
	if book.title != "合成 KF8 书" {
		t.Errorf("书名 = %q", book.title)
	}
	if len(book.chapters) != 2 {
		t.Fatalf("章节数 = %d, want 2：%q", len(book.chapters), book.chapters)
	}
	// 碎片要拼回章 A。
	if !strings.Contains(book.chapters[0], "碎片正文内容") {
		t.Errorf("碎片未拼回章 A：%s", book.chapters[0])
	}
	// 章 B 不含碎片内容。
	if strings.Contains(book.chapters[1], "碎片正文内容") {
		t.Errorf("碎片泄漏到章 B：%s", book.chapters[1])
	}
	// CSS flow 段被提取。
	if css, ok := book.css[1]; !ok || css != "body { color: red; }" {
		t.Errorf("CSS flow 段缺失：%v", book.css)
	}
	if len(book.images) < 1 {
		t.Errorf("图片资源缺失：%v", book.images)
	}
}

// ---------------------------------------------------------------------------
// DRM 与错误路径

func TestConvertMobiRejectsDRM(t *testing.T) {
	rec0 := buildTestRecord0(struct {
		compression uint32
		textLen     int
		recCount    int
		encryption  uint32
		version     uint32
		encoding    uint32
		firstImage  uint32
		fullName    string
		exth        []byte
		extraFlags  uint16
		fdstIdx     uint32
		fdstCount   uint32
		skelIdx     uint32
		fragIdx     uint32
	}{
		compression: 1,
		textLen:     4,
		recCount:    1,
		encryption:  1,
		version:     6,
		encoding:    65001,
		fullName:    "加密书",
	})
	data := buildTestPDB([][]byte{rec0, []byte("<p>x</p>")})
	if _, err := convertMobiData(data); err != errEncrypted {
		t.Fatalf("期望 errEncrypted，得到 %v", err)
	}
}

func TestConvertMobiRejectsGarbage(t *testing.T) {
	if _, err := convertMobiData([]byte("not a pdb file at all")); err != errBadMobi {
		t.Fatalf("期望 errBadMobi，得到 %v", err)
	}
}

// importOne 全链路：mobi 文件 → book 记录，book.epub 可被 parseEpub 读回。
func TestImportOneMobiEndToEnd(t *testing.T) {
	html := "<html><head></head><body><p>唯一一章</p><mbp:pagebreak/><p>另一章</p></body></html>"
	rec0 := buildTestRecord0(struct {
		compression uint32
		textLen     int
		recCount    int
		encryption  uint32
		version     uint32
		encoding    uint32
		firstImage  uint32
		fullName    string
		exth        []byte
		extraFlags  uint16
		fdstIdx     uint32
		fdstCount   uint32
		skelIdx     uint32
		fragIdx     uint32
	}{
		compression: 1,
		textLen:     len(html),
		recCount:    1,
		encoding:    65001,
		version:     6,
		fullName:    "端到端书",
	})
	data := buildTestPDB([][]byte{rec0, []byte(html)})
	dir := t.TempDir()
	path := filepath.Join(dir, "sample.mobi")
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
	// saveParsedBook 依赖 booksDir 全局；这里只验证转换和解析，不落库。
	epubBytes, err := convertMobiFile(path)
	if err != nil {
		t.Fatalf("convertMobiFile 失败：%v", err)
	}
	epubPath := filepath.Join(dir, "converted.epub")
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
