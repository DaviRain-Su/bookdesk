package mobi

// MOBI / AZW3 导入：把 MOBI 容器（mobi6、KF8/azw3、mobi6+KF8 混合）转成
// EPUB 字节流，之后走 parseEpub / saveParsedBook 的既有链路，阅读、划线、
// 搜索、AI 上下文全部复用。
//
// 格式要点（对照 MobileRead wiki、libmobi 与 KindleUnpack 的公开实现）：
//   - PDB 容器：type/creator "BOOKMOBI"，76 字节后是记录偏移表。
//   - Record 0：PalmDOC 头（压缩方式、文本记录数）+ MOBI 头（元数据、
//     HUFF/CDIC、资源起点等）+ 可选 EXTH（作者、封面记录号等）。
//   - 压缩：1 无、2 PalmDOC LZ77、17480 HUFF/CDIC（azw3 常见）。
//   - 文本记录尾部有 extra flags 描述的 trailing bytes，解压前要剥掉。
//   - KF8（version 8）：正文按 skeleton/fragment INDX 重新拼装成章节，
//     资源引用是 kindle:embed / recindex，指向资源区的 1-based 记录号。
//   - mobi6：正文是一整块 HTML，按 <mbp:pagebreak> 切章，内链用 filepos。
//   - 混合文件：EXTH 121 指向 BOUNDARY 记录，其后是完整的 KF8 部分，
//     所有记录号字段相对 KF8 record 0，统一加 offset 换算。
//   - 加密文件（encryptionType != 0）一律按 DRM 拒绝。

import (
	"archive/zip"
	"bytes"
	"errors"
	"fmt"
	"html"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

var (
	ErrBadMobi   = errors.New("bad mobi")
	ErrEncrypted = errors.New("encrypted")
)

// ---------------------------------------------------------------------------
// PDB 容器与 Record 0

type mobiPdb struct {
	records [][]byte
}

func readMobiPdb(data []byte) (*mobiPdb, error) {
	if len(data) < 80 || string(data[60:68]) != "BOOKMOBI" {
		return nil, ErrBadMobi
	}
	count := int(be16(data[76:]))
	if count == 0 || 78+count*8 > len(data) {
		return nil, ErrBadMobi
	}
	offsets := make([]int64, count+1)
	for i := 0; i < count; i++ {
		offsets[i] = int64(be32(data[78+i*8:]))
	}
	offsets[count] = int64(len(data))
	records := make([][]byte, count)
	for i := 0; i < count; i++ {
		start, end := offsets[i], offsets[i+1]
		if start < 0 || end > int64(len(data)) || start >= end {
			return nil, ErrBadMobi
		}
		records[i] = data[start:end]
	}
	return &mobiPdb{records: records}, nil
}

// mobiHeader 是 Record 0 里我们关心的字段。
type mobiHeader struct {
	compression  uint32 // 1 无、2 PalmDOC、17480 HUFF/CDIC
	textLen      uint32
	textRecCount uint32
	recordSize   uint32
	encryption   uint32 // 非 0 即 DRM
	version      uint32 // 8 = KF8
	encoding     uint32 // 65001 UTF-8、1252 CP1252
	fullName     string
	firstImage   uint32
	huffIdx      uint32
	huffCnt      uint32
	extraFlags   uint16
	exth         map[uint32][]byte
	fdstIdx      uint32 // 仅 KF8 有效
	fdstCount    uint32
	skelIdx      uint32
	fragIdx      uint32
	ncxIdx       uint32
}

const mobiFdstNone = 0xFFFFFFFF

func parseMobiRecord0(rec []byte) (*mobiHeader, error) {
	if len(rec) < 16 {
		return nil, ErrBadMobi
	}
	h := &mobiHeader{fdstIdx: mobiFdstNone, skelIdx: mobiFdstNone, fragIdx: mobiFdstNone, ncxIdx: mobiFdstNone}
	h.compression = uint32(be16(rec[0:]))
	h.textLen = be32(rec[4:])
	h.textRecCount = uint32(be16(rec[8:]))
	h.recordSize = uint32(be16(rec[10:]))
	h.encryption = uint32(be16(rec[12:]))
	switch h.compression {
	case 1, 2, 17480:
	default:
		return nil, ErrBadMobi
	}
	if len(rec) < 24 || string(rec[16:20]) != "MOBI" {
		// 老的 PalmDOC 文件没有 MOBI 头，仍然可以读正文。
		return h, nil
	}
	hdrLen := be32(rec[20:])
	if hdrLen < 8 || int(hdrLen)+16 > len(rec) {
		return nil, ErrBadMobi
	}
	h.version = be32(rec[36:])
	h.encoding = be32(rec[28:])
	if h.encoding != 65001 && h.encoding != 1252 {
		h.encoding = 65001
	}
	if len(rec) >= 92 {
		// 书名存在 record 0 里，full_name_offset 相对 record 0 起点。
		nameOff := be32(rec[84:])
		nameLen := be32(rec[88:])
		if nameOff > 0 && nameLen > 0 && int(nameOff+nameLen) <= len(rec) {
			h.fullName = string(rec[nameOff : nameOff+nameLen])
		}
	}
	if len(rec) >= 112 {
		h.firstImage = be32(rec[108:])
	}
	if len(rec) >= 120 {
		h.huffIdx = be32(rec[112:])
		h.huffCnt = be32(rec[116:])
	}
	if hdrLen >= 0xE4 && len(rec) >= 244 {
		h.extraFlags = be16(rec[242:])
	}
	if h.version == 8 {
		// KF8 专属字段：FDST 分区表和 skeleton/fragment INDX。
		// 真实 KF8 文件的 MOBI 头长度是 0xE8 或 0x108，字段按需读取。
		if hdrLen >= 0xE8 && len(rec) >= 200 {
			h.fdstIdx = be32(rec[192:])
			h.fdstCount = be32(rec[196:])
		}
		if hdrLen >= 0xE8 && len(rec) >= 248 {
			h.ncxIdx = be32(rec[244:])
		}
		if hdrLen >= 0xF0 && len(rec) >= 256 {
			h.fragIdx = be32(rec[248:])
			h.skelIdx = be32(rec[252:])
		}
	}
	// EXTH 头紧跟 MOBI 头之后，exth flags 的 0x40 位标记存在。
	if len(rec) >= 132 {
		exthFlags := be32(rec[128:])
		if exthFlags&0x40 != 0 {
			start := 16 + int(hdrLen)
			if start+12 <= len(rec) && string(rec[start:start+4]) == "EXTH" {
				h.exth = parseExth(rec[start:])
			}
		}
	}
	return h, nil
}

func parseExth(data []byte) map[uint32][]byte {
	out := map[uint32][]byte{}
	if len(data) < 12 {
		return out
	}
	count := int(be32(data[8:]))
	pos := 12
	for i := 0; i < count && pos+8 <= len(data); i++ {
		tag := be32(data[pos:])
		size := int(be32(data[pos+4:]))
		if size < 8 || pos+size > len(data) {
			break
		}
		val := data[pos+8 : pos+size]
		// 同一 tag 可能出现多条（多作者），首条优先。
		if _, ok := out[tag]; !ok {
			out[tag] = val
		}
		pos += size
	}
	return out
}

func exthU32(h *mobiHeader, tag uint32) (uint32, bool) {
	if h == nil {
		return 0, false
	}
	v, ok := h.exth[tag]
	if !ok || len(v) < 4 {
		return 0, false
	}
	return be32(v), true
}

func exthString(h *mobiHeader, tag uint32) (string, bool) {
	if h == nil {
		return "", false
	}
	v, ok := h.exth[tag]
	if !ok {
		return "", false
	}
	return string(v), true
}

func be16(b []byte) uint16 { return uint16(b[0])<<8 | uint16(b[1]) }
func be32(b []byte) uint32 {
	return uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])
}

// ---------------------------------------------------------------------------
// 解压

// mobiTrailingSize 计算文本记录尾部的多余字节（extra flags 描述）。
// bit 15 到 1：每个置位 flag 对应一个 trailing entry，从记录末尾向前
// 依次是「数据长度（反向变长整数）+ 数据」；bit 0 是 multibyte 尾区，
// 大小由最后一个字节的低两位给出。
func mobiTrailingSize(rec []byte, flags uint16) int {
	total := 0
	p := len(rec) - 1
	for bit := 15; bit > 0; bit-- {
		if flags&(1<<bit) == 0 {
			continue
		}
		if p < 0 {
			return total
		}
		val := 0
		shift := 0
		cnt := 0
		for cnt < 4 {
			b := rec[p]
			p--
			cnt++
			val |= int(b&0x7f) << shift
			shift += 7
			if b&0x80 != 0 {
				break
			}
		}
		total += val + cnt
		p -= val
	}
	if flags&1 != 0 && p >= 0 {
		total += int(rec[p]&0x3) + 1
	}
	return total
}

// palmDocDecompress 是 PalmDOC 版 LZ77。
func palmDocDecompress(src []byte) []byte {
	out := make([]byte, 0, len(src)*8)
	i := 0
	for i < len(src) {
		b := src[i]
		i++
		switch {
		case b >= 0xc0:
			out = append(out, ' ', b^0x80)
		case b >= 0x80:
			if i >= len(src) {
				return out
			}
			n := src[i]
			i++
			dist := (int(b&0x3f) << 5) | int(n>>3)
			length := int(n&0x7) + 3
			if dist == 0 || dist > len(out) {
				return out
			}
			for j := 0; j < length; j++ {
				out = append(out, out[len(out)-dist])
			}
		case b >= 0x09:
			out = append(out, b)
		case b >= 0x01:
			n := int(b)
			if i+n > len(src) {
				n = len(src) - i
			}
			out = append(out, src[i:i+n]...)
			i += n
		default:
			out = append(out, b)
		}
	}
	return out
}

// mobiHuff 是 HUFF/CDIC 解压表。
type mobiHuff struct {
	table1  [256]uint32
	mincode [34]uint32
	maxcode [34]uint32
	dictLen uint32   // 每个 CDIC 的 code length
	count   uint32   // 符号总数
	offsets []uint32 // 符号在字典区的偏移
	symbols [][]byte // 每个 CDIC 的字典数据（header 16 字节之后）
}

func parseHuffCdic(records [][]byte, huffIdx, huffCnt uint32) (*mobiHuff, error) {
	if huffIdx == 0 || int(huffIdx) >= len(records) || huffCnt < 2 || int(huffIdx+huffCnt) > len(records) {
		return nil, ErrBadMobi
	}
	h := &mobiHuff{}
	huff := records[huffIdx]
	if len(huff) < 24 || string(huff[0:4]) != "HUFF" || be32(huff[4:]) < 24 {
		return nil, ErrBadMobi
	}
	data1 := be32(huff[8:])
	data2 := be32(huff[12:])
	if int(data1)+256*4 > len(huff) || int(data2)+32*8 > len(huff) {
		return nil, ErrBadMobi
	}
	for i := 0; i < 256; i++ {
		h.table1[i] = be32(huff[int(data1)+i*4:])
	}
	h.mincode[0] = 0
	h.maxcode[0] = 0xFFFFFFFF
	for i := 1; i < 33; i++ {
		mincode := be32(huff[int(data2)+(i-1)*8:])
		maxcode := be32(huff[int(data2)+(i-1)*8+4:])
		h.mincode[i] = mincode << (32 - i)
		h.maxcode[i] = (maxcode+1)<<(32-i) - 1
	}
	for n := uint32(1); n < huffCnt; n++ {
		cdic := records[huffIdx+n]
		if len(cdic) < 20 || string(cdic[0:4]) != "CDIC" || be32(cdic[4:]) < 16 {
			return nil, ErrBadMobi
		}
		indexCount := be32(cdic[8:])
		codeLen := be32(cdic[12:])
		if codeLen == 0 || codeLen > 32 {
			return nil, ErrBadMobi
		}
		if h.dictLen == 0 {
			h.dictLen = codeLen
			h.count = indexCount
			if indexCount == 0 || int(indexCount) > 1<<20 {
				return nil, ErrBadMobi
			}
			h.offsets = make([]uint32, indexCount)
		} else if h.dictLen != codeLen || h.count != indexCount {
			return nil, ErrBadMobi
		}
		// 这条 CDIC 覆盖 2^codeLen 个符号入口。
		begin := int(n-1) << codeLen
		end := begin + 1<<codeLen
		if end > int(indexCount) {
			end = int(indexCount)
		}
		for i := begin; i < end; i++ {
			if 16+(i-begin)*2+2 > len(cdic) {
				return nil, ErrBadMobi
			}
			off := be16(cdic[16+(i-begin)*2:])
			if int(off)+2 > len(cdic)-16 {
				return nil, ErrBadMobi
			}
			h.offsets[i] = uint32(off)
		}
		h.symbols = append(h.symbols, cdic[16:])
	}
	if len(h.symbols) == 0 {
		return nil, ErrBadMobi
	}
	return h, nil
}

// decompress 解压一个 HUFF/CDIC 记录。位流按 4 字节重叠的 64 位窗口读取。
func (h *mobiHuff) decompress(src []byte) ([]byte, error) {
	var out []byte
	var buf uint64
	bitcount := 32
	pos := 0
	fill := func() uint64 {
		var v uint64
		for i := 0; i < 8; i++ {
			v <<= 8
			if pos+i < len(src) {
				v |= uint64(src[pos+i])
			}
		}
		pos += 4
		return v
	}
	buf = fill()
	bitsleft := len(src) * 8
	// 主循环：和 libmobi 的实现一致，位窗口按 4 字节推进。
	for {
		if bitcount <= 0 {
			bitcount += 32
			buf = fill()
		}
		code := uint32(buf >> uint(bitcount))
		t1 := h.table1[code>>24]
		codeLength := t1 & 0x1f
		maxcode := ((t1>>8)+1)<<(32-codeLength) - 1
		if t1&0x80 == 0 {
			for code < h.mincode[codeLength] {
				codeLength++
				if codeLength >= 33 {
					return nil, ErrBadMobi
				}
			}
			maxcode = h.maxcode[codeLength]
		}
		bitcount -= int(codeLength)
		bitsleft -= int(codeLength)
		if bitsleft < 0 {
			break
		}
		index := (maxcode - code) >> (32 - codeLength)
		if index >= h.count {
			return nil, ErrBadMobi
		}
		cdic := index >> h.dictLen
		if int(cdic) >= len(h.symbols) {
			return nil, ErrBadMobi
		}
		dict := h.symbols[cdic]
		off := int(h.offsets[index])
		if off+2 > len(dict) {
			return nil, ErrBadMobi
		}
		symLen := int(be16(dict[off:]))
		isPlain := symLen>>15 != 0
		symLen &= 0x7fff
		off += 2
		if off+symLen > len(dict) {
			return nil, ErrBadMobi
		}
		if isPlain {
			out = append(out, dict[off:off+symLen]...)
		} else {
			out = append(out, palmDocDecompress(dict[off:off+symLen])...)
		}
	}
	return out, nil
}

// cp1252 高位区（0x80-0x9F）到 Unicode 的映射，其余按 Latin-1。
var cp1252High = [32]rune{
	0x20AC, 0x81, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021,
	0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8D, 0x017D, 0x8F,
	0x90, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014,
	0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x9D, 0x017E, 0x0178,
}

func decodeMobiText(data []byte, encoding uint32) string {
	if encoding == 1252 {
		runes := make([]rune, 0, len(data))
		for _, b := range data {
			if b >= 0x80 && b < 0xA0 {
				runes = append(runes, cp1252High[b-0x80])
			} else {
				runes = append(runes, rune(b))
			}
		}
		return string(runes)
	}
	// 有些 z-lib 生成的文件在 UTF-8 正文里混着个别 GBK 字节序列，
	// 直接存库会被 SQLite 拒收（text must be UTF-8）；清洗成替换符。
	if !utf8.Valid(data) {
		data = bytes.ToValidUTF8(data, []byte("�"))
	}
	return string(data)
}

// sanitizeMobiUTF8 把字符串里的无效 UTF-8 序列替换成替换符。
// fullName / EXTH / KF8 fragment 是文件里的原始字节，都可能混入无效序列。
func sanitizeMobiUTF8(s string) string {
	if utf8.ValidString(s) {
		return s
	}
	return string(bytes.ToValidUTF8([]byte(s), []byte("�")))
}

// mobiDecompressText 拼接并解压全部文本记录，按 PalmDOC 头声明的长度截断。
func mobiDecompressText(records [][]byte, h *mobiHeader, kf8offset int, hc *mobiHuff) (string, error) {
	count := int(h.textRecCount)
	if count <= 0 || count > len(records)-1-kf8offset {
		count = len(records) - 1 - kf8offset
	}
	if count <= 0 {
		return "", ErrBadMobi
	}
	var buf bytes.Buffer
	for i := 1; i <= count; i++ {
		rec := records[kf8offset+i]
		if h.extraFlags != 0 {
			extra := mobiTrailingSize(rec, h.extraFlags)
			if extra > 0 && extra < len(rec) {
				rec = rec[:len(rec)-extra]
			}
		}
		var decoded []byte
		switch h.compression {
		case 2:
			decoded = palmDocDecompress(rec)
		case 17480:
			if hc == nil {
				return "", ErrBadMobi
			}
			out, err := hc.decompress(rec)
			if err != nil {
				return "", err
			}
			decoded = out
		default:
			decoded = rec
		}
		buf.Write(decoded)
	}
	full := buf.Bytes()
	if int(h.textLen) > 0 && int(h.textLen) <= len(full) {
		full = full[:h.textLen]
	}
	return decodeMobiText(full, h.encoding), nil
}

// ---------------------------------------------------------------------------
// KF8 INDX（skeleton / fragment 索引）

type mobiIndxEntry struct {
	text string
	tags map[uint32][]uint32
}

func indxTag(e *mobiIndxEntry, tag uint32) []uint32 {
	return e.tags[tag]
}

// decodeVWI 读正向变长整数（高位字节在前，带 0x80 停止位），返回值和消耗字节数。
func decodeVWI(data []byte, off int) (uint32, int) {
	var val uint32
	consumed := 0
	for off+consumed < len(data) {
		b := data[off+consumed]
		consumed++
		val = val<<7 | uint32(b&0x7f)
		if b&0x80 != 0 {
			break
		}
	}
	return val, consumed
}

type mobiTagSpec struct {
	tag            uint32
	valuesPerEntry uint32
	mask           uint32
	endFlag        uint32
}

// parseIndx 解析一个 INDX 组（主记录 + 条目记录 + CTOC）。
func parseIndx(records [][]byte, idx int) ([]mobiIndxEntry, map[int]string, error) {
	if idx <= 0 || idx >= len(records) {
		return nil, nil, ErrBadMobi
	}
	head := records[idx]
	if len(head) < 56 || string(head[0:4]) != "INDX" {
		return nil, nil, ErrBadMobi
	}
	hdrLen := be32(head[4:])
	// INDX 头字段顺序：len, nul1, type, gen, start, count, code, ..., nctoc。
	entryCountMain := be32(head[24:])
	encCode := be32(head[28:])
	nctoc := be32(head[52:])
	if encCode == 0xFDEA {
		// 字典类索引用特殊编码，本书不支持。
		return nil, nil, ErrBadMobi
	}
	controlBytes := 0
	var tags []mobiTagSpec
	if int(hdrLen) > 0 && int(hdrLen)+4 <= len(head) && string(head[hdrLen:hdrLen+4]) == "TAGX" {
		tx := head[hdrLen:]
		firstEntry := int(be32(tx[4:]))
		controlBytes = int(be32(tx[8:]))
		for i := 12; i+4 <= firstEntry; i += 4 {
			tags = append(tags, mobiTagSpec{
				tag:            uint32(tx[i]),
				valuesPerEntry: uint32(tx[i+1]),
				mask:           uint32(tx[i+2]),
				endFlag:        uint32(tx[i+3]),
			})
		}
	}

	// CTOC 文本块在条目记录之后。
	ctocText := map[int]string{}
	if nctoc > 0 {
		recOff := 0
		for j := uint32(0); j < nctoc; j++ {
			pos := idx + int(entryCountMain) + 1 + int(j)
			if pos >= len(records) {
				break
			}
			data := records[pos]
			off := 0
			for off < len(data) && data[off] != 0 {
				nameLen, consumed := decodeVWI(data, off)
				off += consumed
				if nameLen == 0 || off+int(nameLen) > len(data) {
					break
				}
				ctocText[recOff+off] = string(data[off : off+int(nameLen)])
				off += int(nameLen)
			}
			recOff += 0x10000
		}
	}

	var entries []mobiIndxEntry
	for i := 1; i <= int(entryCountMain); i++ {
		pos := idx + i
		if pos >= len(records) {
			break
		}
		data := records[pos]
		if len(data) < 16 || string(data[0:4]) != "INDX" {
			continue
		}
		idxtPos := int(be32(data[20:]))
		entryCount := int(be32(data[24:]))
		if idxtPos <= 0 || idxtPos+2*entryCount+2 > len(data) {
			continue
		}
		positions := make([]int, 0, entryCount+1)
		for j := 0; j < entryCount; j++ {
			positions = append(positions, int(be16(data[idxtPos+4+2*j:])))
		}
		positions = append(positions, idxtPos)
		for j := 0; j < entryCount; j++ {
			startPos := positions[j]
			endPos := positions[j+1]
			if startPos >= len(data) || startPos >= endPos {
				continue
			}
			textLen := int(data[startPos])
			if startPos+1+textLen > len(data) {
				continue
			}
			text := data[startPos+1 : startPos+1+textLen]
			tagMap, err := decodeTagMap(controlBytes, tags, data[startPos+1+textLen:endPos])
			if err != nil {
				continue
			}
			entries = append(entries, mobiIndxEntry{text: string(text), tags: tagMap})
		}
	}
	return entries, ctocText, nil
}

// decodeTagMap 解析条目里的 tag 值（对照 KindleUnpack getTagMap）。
func decodeTagMap(controlBytes int, tags []mobiTagSpec, data []byte) (map[uint32][]uint32, error) {
	out := map[uint32][]uint32{}
	if data == nil {
		return out, nil
	}
	type pending struct {
		tag            uint32
		valuesPerEntry uint32
		valueCnt       uint32 // count 模式：要读 valueCnt 组
		valueByte      uint32 // 字节模式：值流总字节数
		values         []uint32
		byteMode       bool
	}
	var pendings []pending
	dataStart := controlBytes
	controlIndex := 0
	for _, spec := range tags {
		if spec.endFlag == 1 {
			controlIndex++
			continue
		}
		if controlIndex >= controlBytes || controlIndex >= len(data) {
			break
		}
		value := uint32(data[controlIndex]) & spec.mask
		if value == 0 {
			continue
		}
		if value == spec.mask {
			if bitsCount(spec.mask) > 1 {
				// 全部位为 1 且掩码不止一位：后面跟变长字节数。
				v, consumed := decodeVWI(data, dataStart)
				dataStart += consumed
				pendings = append(pendings, pending{tag: spec.tag, valuesPerEntry: spec.valuesPerEntry, valueByte: v, byteMode: true})
			} else {
				pendings = append(pendings, pending{tag: spec.tag, valuesPerEntry: spec.valuesPerEntry, valueCnt: 1})
			}
		} else {
			// 掩码内嵌的计数值：右移到低位。
			m := spec.mask
			for m&0x01 == 0 {
				m >>= 1
				value >>= 1
			}
			pendings = append(pendings, pending{tag: spec.tag, valuesPerEntry: spec.valuesPerEntry, valueCnt: value})
		}
	}
	for _, p := range pendings {
		if p.byteMode {
			total := 0
			for total < int(p.valueByte) {
				v, consumed := decodeVWI(data, dataStart)
				dataStart += consumed
				total += consumed
				if consumed == 0 {
					break
				}
				p.values = append(p.values, v)
			}
		} else {
			for i := uint32(0); i < p.valueCnt*p.valuesPerEntry; i++ {
				v, consumed := decodeVWI(data, dataStart)
				dataStart += consumed
				if consumed == 0 {
					break
				}
				p.values = append(p.values, v)
			}
		}
		out[p.tag] = p.values
	}
	return out, nil
}

func bitsCount(v uint32) int {
	n := 0
	for v != 0 {
		n += int(v & 1)
		v >>= 1
	}
	return n
}

// ---------------------------------------------------------------------------
// FDST 分区表（KF8 flow 划分）

func parseFdst(records [][]byte, idx int) ([][2]uint32, error) {
	if idx <= 0 || idx >= len(records) {
		return nil, ErrBadMobi
	}
	rec := records[idx]
	if len(rec) < 16 || string(rec[0:4]) != "FDST" {
		return nil, ErrBadMobi
	}
	count := int(be32(rec[8:]))
	if count == 0 || 12+count*8 > len(rec) {
		return nil, ErrBadMobi
	}
	table := make([][2]uint32, count)
	for i := 0; i < count; i++ {
		table[i][0] = be32(rec[12+i*8:])
		table[i][1] = be32(rec[12+i*8+4:])
	}
	return table, nil
}

// ---------------------------------------------------------------------------
// KF8 skeleton/fragment 重建

// rebuildKF8Parts 按 skeleton 和 fragment 索引把碎片化的正文拼回章节 HTML。
func rebuildKF8Parts(text []byte, records [][]byte, h *mobiHeader, kf8offset int) ([][]byte, error) {
	if h.skelIdx == mobiFdstNone || h.fragIdx == mobiFdstNone {
		return nil, ErrBadMobi
	}
	skelEntries, _, err := parseIndx(records, int(h.skelIdx)+kf8offset)
	if err != nil || len(skelEntries) == 0 {
		return nil, ErrBadMobi
	}
	fragEntries, _, err := parseIndx(records, int(h.fragIdx)+kf8offset)
	if err != nil {
		return nil, ErrBadMobi
	}
	// 正文区间由 FDST 第 0 段给出。
	bodyStart, bodyEnd := 0, len(text)
	if h.fdstIdx != mobiFdstNone {
		if table, err := parseFdst(records, int(h.fdstIdx)+kf8offset); err == nil && len(table) > 0 {
			bodyStart = int(table[0][0])
			bodyEnd = int(table[0][1])
		}
	}
	if bodyStart < 0 || bodyEnd > len(text) || bodyStart >= bodyEnd {
		bodyStart, bodyEnd = 0, len(text)
	}
	body := text[bodyStart:bodyEnd]

	parts := rebuildKF8ByTable(body, skelEntries, fragEntries)
	if len(parts) > 0 && kf8PartsLookSound(parts) {
		return parts, nil
	}
	// 一些工具（如 z-lib 的转换器）写出的 skeleton/fragment 坐标本身
	// 有渐进性偏差：每个骨架的开头被上一段 fragment 的尾巴吃掉几字节、
	// 结尾混进下一段 fragment 的开头，误差逐章累积（头丢 <?xml、尾多
	// <p class=...）。flow 里 fragment 内容紧跟本骨架连续排布，所以按
	// <?xml / </html> 的内容特征重新定位骨架真实区间即可修复，不信任
	// 烂掉的坐标。
	aligned, err := rebuildKF8Aligned(body, skelEntries, fragEntries)
	if err == nil && len(aligned) > 0 {
		return aligned, nil
	}
	// 锚点扫描不成立（如无 XML 声明的文件）时退回按表重建的结果——
	// 坐标可能不准，但碎片至少拼回了骨架，比整块单章好。
	if len(parts) > 0 {
		return parts, nil
	}
	return nil, ErrBadMobi
}

// kf8PartsLookSound 校验重建出的每个 part 是否是完整文档：完整 part 以
// <?xml 或 <html 开头、以 </html> 收尾。坐标表烂掉时会出现 " version=..."
// 这种被截断的开头，靠它判别。
func kf8PartsLookSound(parts [][]byte) bool {
	for _, p := range parts {
		s := bytes.TrimLeft(p, " \t\r\n")
		if !bytes.HasPrefix(s, []byte("<?xml")) && !bytes.HasPrefix(s, []byte("<html")) {
			return false
		}
		if !bytes.Contains(p, []byte("</html>")) {
			return false
		}
	}
	return true
}

// rebuildKF8ByTable 按索引表坐标重建：fragment 内容紧跟骨架连续排布，
// 从骨架末尾开始顺序取 fragcnt 段，按各条目 label（全书绝对插入位置）
// 插回骨架。
func rebuildKF8ByTable(body []byte, skelEntries, fragEntries []mobiIndxEntry) [][]byte {
	var parts [][]byte
	fragPtr := 0
	for _, skel := range skelEntries {
		posLen := indxTag(&skel, 6)
		fragCount := uint32(0)
		if v := indxTag(&skel, 1); len(v) > 0 {
			fragCount = v[0]
		}
		if len(posLen) < 2 {
			continue
		}
		start, length := int(posLen[0]), int(posLen[1])
		if start < 0 || start+length > len(body) {
			continue
		}
		base := start + length
		skeleton := append([]byte{}, body[start:base]...)
		for i := uint32(0); i < fragCount && fragPtr < len(fragEntries); i++ {
			fe := fragEntries[fragPtr]
			fragPtr++
			insertPos, err := strconv.Atoi(strings.TrimSpace(fe.text))
			if err != nil {
				continue
			}
			seg := indxTag(&fe, 6)
			if len(seg) < 2 {
				continue
			}
			segLen := int(seg[1])
			if base+segLen > len(body) || segLen < 0 {
				break
			}
			slice := body[base : base+segLen]
			ins := insertPos - start
			if ins < 0 || ins > len(skeleton) {
				// 插入位置越界时放到骨架末尾，尽量保住内容。
				ins = len(skeleton)
			}
			skeleton = append(skeleton[:ins], append(append([]byte{}, slice...), skeleton[ins:]...)...)
			base += segLen
		}
		parts = append(parts, skeleton)
	}
	return parts
}

// kf8FixInsertBoundary 把落在标签中间的插入点挪到标签边界上：
// 插入点之前若有一个未闭合的 '<'（生成器的书签偏差劈开了标签），
// 闭合标签（</...）插到它开始之前、普通标签（<...>）插到它结束
// 之后，避免正文把 </body> 之类标签劈成两半。
func kf8FixInsertBoundary(skeleton []byte, ins int) int {
	if ins <= 0 || ins >= len(skeleton) {
		return ins
	}
	head := skeleton[:ins]
	lt := bytes.LastIndexByte(head, '<')
	gt := bytes.LastIndexByte(head, '>')
	if lt < 0 || gt >= lt {
		return ins // 插入点不在标签内
	}
	if lt+1 < len(skeleton) && skeleton[lt+1] == '/' {
		return lt // 闭合标签：正文插在它前面
	}
	if q := bytes.IndexByte(skeleton[lt:], '>'); q >= 0 {
		return lt + q + 1 // 打开标签：正文插在它后面
	}
	return lt
}

// rebuildKF8Aligned 坐标表烂掉时的兜底重建。z-lib 之类的转换器写出的
// skeleton 坐标有全书累积漂移（滚雪球 86 个骨架累计偏移上千字节），不能
// 逐个对齐。骨架是 <?xml 开头、</html> 收尾的 ~400 字节外壳，全文里
// <?xml 与 </html> 各出现一次每骨架（正文 fragment 里不会有），所以
// 直接全文扫描锚点，与 skeleton 条目按顺序一一配对：part i = 骨架
// [锚点i, </html>i) + 连续正文块 [骨架尾i, 锚点i+1) 按 label 插回。
func rebuildKF8Aligned(body []byte, skelEntries, fragEntries []mobiIndxEntry) ([][]byte, error) {
	if len(skelEntries) == 0 || len(fragEntries) < len(skelEntries) {
		return nil, ErrBadMobi
	}
	var anchors []int
	for off := 0; ; {
		p := bytes.Index(body[off:], []byte("<?xml"))
		if p < 0 {
			break
		}
		anchors = append(anchors, off+p)
		off += p + 5
	}
	if len(anchors) != len(skelEntries) {
		return nil, ErrBadMobi
	}
	var htmls []int
	for off := 0; ; {
		p := bytes.Index(body[off:], []byte("</html>"))
		if p < 0 {
			break
		}
		htmls = append(htmls, off+p)
		off += p + 7
	}
	if len(htmls) != len(skelEntries) {
		return nil, ErrBadMobi
	}
	var parts [][]byte
	fragPtr := 0
	for i, skel := range skelEntries {
		fragCount := uint32(0)
		if v := indxTag(&skel, 1); len(v) > 0 {
			fragCount = v[0]
		}
		he := htmls[i] + len("</html>")
		for he < len(body) && (body[he] == '\n' || body[he] == '\r' || body[he] == ' ' || body[he] == '\t') {
			he++
		}
		contentEnd := len(body)
		if i+1 < len(anchors) {
			contentEnd = anchors[i+1]
		}
		if he > contentEnd {
			return nil, ErrBadMobi
		}
		tableStart := 0
		if posLen := indxTag(&skel, 6); len(posLen) >= 2 {
			tableStart = int(posLen[0])
		}
		base := he
		skeleton := append([]byte{}, body[anchors[i]:he]...)
		for n := uint32(0); n < fragCount && fragPtr < len(fragEntries); n++ {
			fe := fragEntries[fragPtr]
			fragPtr++
			insertPos, err := strconv.Atoi(strings.TrimSpace(fe.text))
			if err != nil {
				continue
			}
			seg := indxTag(&fe, 6)
			if len(seg) < 2 {
				continue
			}
			segLen := int(seg[1])
			if segLen < 0 || base+segLen > contentEnd {
				// len 有误差或区间错位时，把剩余内容整块插进去，
				// 保住正文。
				segLen = contentEnd - base
				if segLen <= 0 {
					break
				}
			}
			slice := body[base : base+segLen]
			base += segLen
			// 插入点：label 与表坐标同出一源，全书累积漂移在
			// label - tableStart 里相消；书签越界（多 fragment part
			// 的 label 是全书坐标）时 clamp 到骨架尾部顺序追加。
			ins := insertPos - tableStart
			if ins < 0 || ins > len(skeleton) {
				ins = len(skeleton)
			}
			ins = kf8FixInsertBoundary(skeleton, ins)
			skeleton = append(skeleton[:ins], append(append([]byte{}, slice...), skeleton[ins:]...)...)
		}
		parts = append(parts, skeleton)
	}
	if len(parts) == 0 {
		return nil, ErrBadMobi
	}
	return parts, nil
}

// ---------------------------------------------------------------------------
// mobi6 章节切分

var reMbpPagebreak = regexp.MustCompile(`(?i)<mbp:pagebreak[^>]*/?>`)

// 章标题段落：z-lib 之类的工具转出的 mobi7 没有标题标签，章标题是
// 独立的短 <p> 段落（如 <p align="justify">第一章</p>）。
var reMobiChapterPara = regexp.MustCompile(`(?is)<p\b[^>]*>\s*(第[0-9一二三四五六七八九十百千零〇两]{1,10}\s*[章回节卷部集][^<]{0,16})\s*</p\s*>`)

// splitKF7Chapters 按 <mbp:pagebreak> 切分整块 HTML，返回章节和每章在
// 原文里的字节起点（filepos 内链映射用）。
func splitKF7Chapters(text string) ([]string, []int) {
	cuts := []int{}
	for _, loc := range reMbpPagebreak.FindAllStringIndex(text, -1) {
		cuts = append(cuts, loc[0], loc[1])
	}
	if len(cuts) == 0 {
		if chapters, offsets, ok := splitByHeadingParagraphs(text); ok {
			return chapters, offsets
		}
		return []string{text}, []int{0}
	}
	var chapters []string
	var offsets []int
	prev := 0
	prevStart := 0
	for i := 0; i+1 < len(cuts); i += 2 {
		seg := text[prev:cuts[i]]
		if strings.TrimSpace(stripHTMLText(seg)) != "" {
			chapters = append(chapters, seg)
			offsets = append(offsets, prevStart)
		} else if len(offsets) > 0 {
			// 空段并进上一章末尾，避免目录里出现空章节。
			chapters[len(chapters)-1] += reMbpPagebreak.ReplaceAllString(seg, "")
		}
		prev = cuts[i+1]
		prevStart = cuts[i+1]
	}
	if tail := text[prev:]; strings.TrimSpace(stripHTMLText(tail)) != "" {
		chapters = append(chapters, tail)
		offsets = append(offsets, prevStart)
	} else if len(offsets) > 0 {
		chapters[len(chapters)-1] += reMbpPagebreak.ReplaceAllString(tail, "")
	}
	if len(chapters) == 0 {
		return []string{text}, []int{0}
	}
	// pagebreak 稀少（切出来就一整块）而全书很长时，多半也是标题
	// 段落结构（如 z-lib 的 mobi7，全书只有零星 pagebreak），再按
	// 「第N章」标题段落切一遍。
	if len(chapters) <= 1 && len(text) > 50000 {
		if chapters2, offsets2, ok := splitByHeadingParagraphs(text); ok {
			return chapters2, offsets2
		}
	}
	return chapters, offsets
}

// splitByHeadingParagraphs 没有 pagebreak 也没有标题标签时，按「第N章」
// 标题段落切分。目录页里的章节列表条目也是「第N章」段落但彼此紧挨着，
// 用与相邻锚点的间距过滤（间距小于阈值的是目录条目，不是章标题）。
func splitByHeadingParagraphs(text string) ([]string, []int, bool) {
	locs := reMobiChapterPara.FindAllStringSubmatchIndex(text, -1)
	if len(locs) < 3 {
		return nil, nil, false
	}
	const minGap = 600
	keep := []int{}
	for k, m := range locs {
		start := m[0]
		ok := true
		if k > 0 && start-locs[k-1][0] < minGap {
			ok = false
		}
		if k+1 < len(locs) && locs[k+1][0]-start < minGap {
			ok = false
		}
		if ok {
			keep = append(keep, start)
		}
	}
	if len(keep) < 3 {
		return nil, nil, false
	}
	var chapters []string
	var offsets []int
	prev := 0
	prevStart := 0
	for _, start := range keep {
		seg := text[prev:start]
		if strings.TrimSpace(stripHTMLText(seg)) != "" || len(chapters) == 0 {
			chapters = append(chapters, seg)
			offsets = append(offsets, prevStart)
		} else if len(offsets) > 0 {
			chapters[len(chapters)-1] += seg
		}
		prev = start
		prevStart = start
	}
	if tail := text[prev:]; strings.TrimSpace(stripHTMLText(tail)) != "" || len(chapters) == 0 {
		chapters = append(chapters, tail)
		offsets = append(offsets, prevStart)
	} else if len(offsets) > 0 {
		chapters[len(chapters)-1] += tail
	}
	return chapters, offsets, true
}

// ---------------------------------------------------------------------------
// 资源与封面


var (
	reSkipBlock = regexp.MustCompile(`(?is)<(head|script|style)\b[^>]*>.*?</(head|script|style)>`)
	reBlockTag  = regexp.MustCompile(`(?i)</?(p|div|br|li|tr|h[1-6]|blockquote|section|article)\b[^>]*>`)
	reAnyTag    = regexp.MustCompile(`<[^>]*>`)
)

func stripHTMLText(src string) string {
	s := reSkipBlock.ReplaceAllString(src, "")
	s = reBlockTag.ReplaceAllString(s, "\n")
	s = reAnyTag.ReplaceAllString(s, "")
	return html.UnescapeString(s)
}

func detectImageExt(data []byte) string {
	switch {
	case len(data) > 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF:
		return "jpg"
	case len(data) > 8 && data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4E && data[3] == 0x47:
		return "png"
	case len(data) > 4 && string(data[0:4]) == "GIF8":
		return "gif"
	case len(data) > 6 && data[0] == 'B' && data[1] == 'M':
		return "bmp"
	}
	return ""
}

// ---------------------------------------------------------------------------
// 转换主流程

type Image struct {
	Ext  string
	Data []byte
}

type Book struct {
	Title    string
	Author   *string
	Language *string
	Cover    []byte
	CoverExt string
	Chapters []string // 章节原始 HTML（尚未包装）
	Titles   []string // 章节标题（空串表示用默认）
	Images   map[uint32]Image
	// CSS 是 FDST 附加 flow 段里的样式表，键为 flow 段号
	// （kindle:flowstyle="N" 引用段 N）。
	CSS map[int]string
	// kf7Offsets 是每章在解压全文里的字节起点（mobi6 用，filepos 映射）；
	// KF8 时为 nil。
	kf7Offsets []int
	kf7Text    string
}

func ConvertData(data []byte) (*Book, error) {
	pdb, err := readMobiPdb(data)
	if err != nil {
		return nil, err
	}
	h, err := parseMobiRecord0(pdb.records[0])
	if err != nil {
		return nil, err
	}
	if h.encryption != 0 {
		return nil, ErrEncrypted
	}

	// 混合文件（mobi6 + KF8）：EXTH 121 指向 BOUNDARY 记录 + 1。
	kf8offset := 0
	if v, ok := exthU32(h, 121); ok && int(v) > 0 && int(v) < len(pdb.records) {
		if string(pdb.records[v-1][0:8]) == "BOUNDARY" {
			kf8offset = int(v)
			h2, err := parseMobiRecord0(pdb.records[kf8offset])
			if err != nil {
				return nil, err
			}
			if h2.encryption != 0 {
				return nil, ErrEncrypted
			}
			h = h2
		}
	}

	var hc *mobiHuff
	if h.compression == 17480 {
		hc, err = parseHuffCdic(pdb.records, h.huffIdx, h.huffCnt)
		if err != nil {
			return nil, err
		}
	}
	text, err := mobiDecompressText(pdb.records, h, kf8offset, hc)
	if err != nil {
		return nil, err
	}

	book := &Book{Images: map[uint32]Image{}, CSS: map[int]string{}}

	// 元数据：书名优先 MOBI header 的 full name，其次 EXTH 503，最后 PDB name。
	// EXTH / fullName / KF8 fragment 都是文件里的原始字节，可能混着无效
	// UTF-8 序列（z-lib 的生成工具有这种瑕疵），存库前统一清洗。
	book.Title = sanitizeMobiUTF8(strings.TrimSpace(h.fullName))
	if book.Title == "" {
		if t, ok := exthString(h, 503); ok {
			book.Title = sanitizeMobiUTF8(strings.TrimSpace(t))
		}
	}
	if book.Title == "" {
		book.Title = sanitizeMobiUTF8(strings.TrimSpace(string(data[0:32])))
	}
	if book.Title == "" {
		book.Title = "未命名书籍"
	}
	if a, ok := exthString(h, 100); ok && strings.TrimSpace(a) != "" {
		author := sanitizeMobiUTF8(strings.TrimSpace(a))
		book.Author = &author
	}
	if lang, ok := exthString(h, 524); ok && strings.TrimSpace(lang) != "" {
		language := sanitizeMobiUTF8(strings.TrimSpace(lang))
		book.Language = &language
	}

	// 章节切分。
	if h.version == 8 {
		if parts, err := rebuildKF8Parts([]byte(text), pdb.records, h, kf8offset); err == nil {
			for _, p := range parts {
				ch := sanitizeMobiUTF8(string(p))
				// 纯外壳的空章（无文本也无图）跳过，避免目录出现空项。
				if strings.TrimSpace(stripHTMLText(ch)) == "" && !strings.Contains(ch, "<img") && !strings.Contains(ch, "<svg") {
					continue
				}
				book.Chapters = append(book.Chapters, ch)
			}
		}
	}
	if len(book.Chapters) == 0 {
		book.Chapters, book.kf7Offsets = splitKF7Chapters(text)
		book.kf7Text = text
	}

	// 资源记录：从 firstImage（不可用时从文本记录之后）起扫描，
	// recindex 是相对资源区起点的 1-based 记录号，跳过的记录也占号。
	firstResource := int(h.firstImage)
	if firstResource <= int(h.textRecCount) {
		firstResource = int(h.textRecCount) + 1
	}
	firstResource += kf8offset
	for i := firstResource; i < len(pdb.records); i++ {
		uid := uint32(i - firstResource)
		ext := detectImageExt(pdb.records[i])
		if ext == "" {
			continue
		}
		book.Images[uid] = Image{Ext: ext, Data: pdb.records[i]}
	}

	// KF8 的附加 flow 段（CSS / 内嵌 SVG），键保留 flow 段号。
	if h.version == 8 && h.fdstIdx != mobiFdstNone {
		if table, err := parseFdst(pdb.records, int(h.fdstIdx)+kf8offset); err == nil {
			for j := 1; j < len(table); j++ {
				start, end := int(table[j][0]), int(table[j][1])
				if start < 0 || end > len(text) || start >= end {
					continue
				}
				seg := text[start:end]
				if strings.Contains(seg, "<svg") {
					book.Images[uint32(1000000+j)] = Image{Ext: "svg", Data: []byte(seg)}
				} else {
					book.CSS[j] = seg
				}
			}
		}
	}

	// 封面：EXTH 201 给出封面记录号（解释有分歧，逐个候选试探），
	// 否则取资源区第一张图。
	if v, ok := exthU32(h, 201); ok && v > 0 {
		candidates := []int{int(v) + kf8offset, firstResource + int(v) - 1, firstResource + int(v)}
		for _, idx := range candidates {
			if idx >= 0 && idx < len(pdb.records) {
				if ext := detectImageExt(pdb.records[idx]); ext != "" {
					book.Cover = pdb.records[idx]
					book.CoverExt = ext
					break
				}
			}
		}
	}
	if book.Cover == nil {
		for uid := uint32(0); ; uid++ {
			img, ok := book.Images[uid]
			if !ok {
				break
			}
			book.Cover = img.Data
			book.CoverExt = img.Ext
			break
		}
	}

	// 正文引用改写：recindex / kindle:embed → images/；mobi6 的 filepos
	// 内链 → 章节链接；kindle:pos 内链（依赖 fragment 表）降级为纯文本。
	for i := range book.Chapters {
		book.Chapters[i] = rewriteMobiHTML(book.Chapters[i], book)
	}
	return book, nil
}

var (
	reImgTag        = regexp.MustCompile(`(?i)<img\b[^>]*>`)
	reRecindexAttr  = regexp.MustCompile(`(?i)\b(recindex|kindle:embed)\s*=\s*"?(\d+)"?`)
	reFileposAttr   = regexp.MustCompile(`(?i)\sfilepos\s*=\s*"?(\d+)"?`)
	reKindlePosHref = regexp.MustCompile(`(?i)(href\s*=\s*")kindle:pos:[^"]*(")`)
	reFlowstyle     = regexp.MustCompile(`(?i)\bkindle:flowstyle\s*=\s*"?(\d+)"?`)
	// KF8 fragment 里的 URL 形式引用：src="kindle:embed:001R?mime=image/jpeg"。
	// NNN 是资源区 1-based 序号（与 recindex 同一套号，跳过的记录也占号），
	// 尾部 R 与 ?mime= 都是 Kindle 的修饰，落库时统一改写成 images/ 文件。
	reKindleEmbedURL = regexp.MustCompile(`(?i)((?:src|xlink:href)\s*=\s*")kindle:embed:(\d+)[^"]*(")`)
)

// rewriteMobiHTML 把 MOBI 特有的资源与链接引用改写成 EPUB 形式。
func rewriteMobiHTML(html string, book *Book) string {
	// URL 形式（KF8）：kindle:embed:NNN... → images/000NNN.ext。
	html = reKindleEmbedURL.ReplaceAllStringFunc(html, func(tag string) string {
		m := reKindleEmbedURL.FindStringSubmatch(tag)
		if m == nil {
			return tag
		}
		uid, err := strconv.ParseUint(m[2], 10, 32)
		if err != nil || uid == 0 {
			return tag
		}
		ext := "jpg"
		if img, ok := book.Images[uint32(uid-1)]; ok {
			ext = img.Ext
		}
		return m[1] + fmt.Sprintf("images/%06d.%s", uid, ext) + m[3]
	})
	html = reImgTag.ReplaceAllStringFunc(html, func(tag string) string {
		return reRecindexAttr.ReplaceAllStringFunc(tag, func(attr string) string {
			m := reRecindexAttr.FindStringSubmatch(attr)
			if m == nil {
				return attr
			}
			uid, err := strconv.ParseUint(m[2], 10, 32)
			if err != nil || uid == 0 {
				return attr
			}
			ext := "jpg"
			if img, ok := book.Images[uint32(uid-1)]; ok {
				ext = img.Ext
			}
			return fmt.Sprintf(` src="images/%06d.%s"`, uid, ext)
		})
	})
	if len(book.kf7Offsets) > 1 {
		html = reFileposAttr.ReplaceAllStringFunc(html, func(attr string) string {
			m := reFileposAttr.FindStringSubmatch(attr)
			if m == nil {
				return attr
			}
			pos, err := strconv.ParseUint(m[1], 10, 64)
			if err != nil {
				return attr
			}
			chap := chapterForOffset(book.kf7Offsets, int(pos))
			if chap < 0 {
				return ""
			}
			return fmt.Sprintf(` href="chap%04d.html"`, chap+1)
		})
	} else {
		html = reFileposAttr.ReplaceAllString(html, "")
	}
	html = reKindlePosHref.ReplaceAllString(html, "$1$2")
	// kindle:flowstyle 引用在打包阶段处理（见 BuildEpub），
	// 这里保留原样。
	return html
}

// chapterForOffset 返回包含字节偏移 pos 的章节序号（0-based）。
func chapterForOffset(offsets []int, pos int) int {
	chap := -1
	for i, start := range offsets {
		if start <= pos {
			chap = i
		} else {
			break
		}
	}
	return chap
}

// ---------------------------------------------------------------------------
// EPUB 打包

var (
	reChapterHeading = regexp.MustCompile(`(?is)<h[1-6][^>]*>(.*?)</h[1-6]>`)
	reChapterTitle   = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
)

// ChapterTitle 从章 HTML 里提取标题：第一个 h1-h6，其次 <title>，
// 再次正文首行（mobi6 的 HTML 通常没有标题标签），都不合适就按序号命名。
func ChapterTitle(html string, index int) string {
	if m := reChapterHeading.FindStringSubmatch(html); m != nil {
		if t := strings.TrimSpace(stripHTMLText(m[1])); t != "" {
			return t
		}
	}
	if m := reChapterTitle.FindStringSubmatch(html); m != nil {
		if t := strings.TrimSpace(stripHTMLText(m[1])); t != "" {
			return t
		}
	}
	text := stripHTMLText(html)
	for _, line := range strings.SplitN(text, "\n", 2) {
		line = strings.TrimSpace(line)
		runes := []rune(line)
		if len(runes) == 0 {
			continue
		}
		if len(runes) > 60 {
			runes = runes[:60]
		}
		return string(runes)
	}
	return fmt.Sprintf("第 %d 节", index+1)
}

// cleanChapterBody 剥掉片头（xml 声明、head、<body>）和片尾（</body></html>）。
func cleanChapterBody(html string) string {
	// KF8 重建出来的章可能带 XML 声明和 doctype。
	if i := strings.Index(strings.ToLower(html), "<html"); i > 0 {
		html = html[i:]
	}
	if i := strings.Index(strings.ToLower(html), "<body"); i >= 0 {
		if gt := strings.IndexByte(html[i:], '>'); gt >= 0 {
			html = html[i+gt+1:]
		}
	}
	if i := strings.LastIndex(strings.ToLower(html), "</body>"); i >= 0 {
		html = html[:i]
	}
	return html
}

func xmlEscape(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch r {
		case '&':
			b.WriteString("&amp;")
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		case '"':
			b.WriteString("&#34;")
		case '\'':
			b.WriteString("&#39;")
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

const mobiEpubContainer = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`

// BuildEpub 把转换结果打包成 EPUB 字节流，交给 parseEpub 走既有链路。
func BuildEpub(book *Book) ([]byte, error) {
	buf := &bytes.Buffer{}
	w := zip.NewWriter(buf)

	// mimetype 必须是第一个 entry 且不压缩。
	mt, err := w.CreateHeader(&zip.FileHeader{Name: "mimetype", Method: zip.Store})
	if err != nil {
		return nil, err
	}
	if _, err := mt.Write([]byte("application/epub+zip")); err != nil {
		return nil, err
	}

	type manifestItemEPUB struct {
		id, href, mediaType, properties string
	}
	var manifest []manifestItemEPUB
	var spine []string

	if err := writeEpubFile(w, "META-INF/container.xml", mobiEpubContainer); err != nil {
		return nil, err
	}

	chapterTitles := make([]string, len(book.Chapters))
	for i, ch := range book.Chapters {
		title := ""
		if i < len(book.Titles) {
			title = book.Titles[i]
		}
		if title == "" {
			title = ChapterTitle(ch, i)
		}
		chapterTitles[i] = title
		href := fmt.Sprintf("text/chap%04d.html", i+1)
		body := cleanChapterBody(ch)
		// flowstyle 引用写在原文的 head 里，剥 head 会一起丢掉，
		// 这里按引用重新生成样式链接（同一章只加一次）。
		linked := map[int]bool{}
		var cssLinks strings.Builder
		for _, m := range reFlowstyle.FindAllStringSubmatch(ch, -1) {
			if n, err := strconv.Atoi(m[1]); err == nil && n > 0 {
				if _, ok := book.CSS[n]; ok && !linked[n] {
					linked[n] = true
					fmt.Fprintf(&cssLinks, `<link rel="stylesheet" type="text/css" href="../styles/flow%04d.css"/>`, n)
				}
			}
		}
		// 章节按 HTML5 落包（mediaType text/html）：epub.js 按扩展名
		// request，.xhtml 会走 application/xhtml+xml 的严格 XML 解析，
		// mobi 正文里的 HTML soup（未闭合标签、&nbsp; 实体）会炸出
		// WebKit 的 XML 错误页；.html 走宽松解析。
		doc := `<html><head><meta charset="utf-8"/><title>` +
			xmlEscape(title) + `</title>` +
			`<link rel="stylesheet" type="text/css" href="book.CSS"/>` +
			cssLinks.String() +
			`</head><body>` + body + `</body></html>`
		if err := writeEpubFile(w, href, doc); err != nil {
			return nil, err
		}
		manifest = append(manifest, manifestItemEPUB{
			id:        fmt.Sprintf("chap%04d", i+1),
			href:      href,
			mediaType: "text/html",
		})
		spine = append(spine, fmt.Sprintf("chap%04d", i+1))
	}

	// 全局基础样式：MOBI 正文没有独立 CSS，给一份最小排版。
	if err := writeEpubFile(w, "text/book.CSS", "p { margin: 0.4em 0; text-indent: 1.5em; }"); err != nil {
		return nil, err
	}
	manifest = append(manifest, manifestItemEPUB{id: "book-css", href: "text/book.CSS", mediaType: "text/css"})

	for i, css := range book.CSS {
		href := fmt.Sprintf("styles/flow%04d.css", i)
		if err := writeEpubFile(w, href, css); err != nil {
			return nil, err
		}
		manifest = append(manifest, manifestItemEPUB{
			id:        fmt.Sprintf("css%04d", i),
			href:      href,
			mediaType: "text/css",
		})
	}

	// 图片按 recindex 写入，文件名与正文里的引用一致（1-based）。
	ids := make([]uint32, 0, len(book.Images))
	for id := range book.Images {
		ids = append(ids, id)
	}
	sortU32(ids)
	for _, id := range ids {
		img := book.Images[id]
		if img.Ext == "svg" {
			// 内嵌 SVG flow，编号沿用 flow 段号（从 1 开始）。
			href := fmt.Sprintf("images/svgflow%04d.svg", id-1000000)
			if err := writeEpubFile(w, href, string(img.Data)); err != nil {
				return nil, err
			}
			manifest = append(manifest, manifestItemEPUB{
				id:        fmt.Sprintf("svgflow%04d", id-1000000),
				href:      href,
				mediaType: "image/svg+xml",
			})
			continue
		}
		href := fmt.Sprintf("images/%06d.%s", id+1, img.Ext)
		if err := writeEpubBytes(w, href, img.Data); err != nil {
			return nil, err
		}
		manifest = append(manifest, manifestItemEPUB{
			id:        fmt.Sprintf("img%06d", id+1),
			href:      href,
			mediaType: imageMediaType(img.Ext),
		})
	}

	// 封面：MOBI 的封面图落成独立文件并在 manifest 标记 cover-image，
	// parseEpub 靠这个 property 提取封面给书架缩略图。
	if book.Cover != nil {
		coverExt := book.CoverExt
		if coverExt == "" {
			coverExt = "jpg"
		}
		coverHref := "images/cover." + coverExt
		if err := writeEpubBytes(w, coverHref, book.Cover); err != nil {
			return nil, err
		}
		manifest = append(manifest, manifestItemEPUB{
			id:         "cover-image",
			href:       coverHref,
			mediaType:  imageMediaType(coverExt),
			properties: "cover-image",
		})
	}

	navItems := make([]string, len(chapterTitles))
	for i, t := range chapterTitles {
		navItems[i] = fmt.Sprintf(`<li><a href="text/chap%04d.html">%s</a></li>`, i+1, xmlEscape(t))
	}
	nav := `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol>` +
		strings.Join(navItems, "") + `</ol></nav></body></html>`
	if err := writeEpubFile(w, "nav.xhtml", nav); err != nil {
		return nil, err
	}
	manifest = append(manifest, manifestItemEPUB{id: "nav", href: "nav.xhtml", mediaType: "application/xhtml+xml", properties: "nav"})

	author := ""
	if book.Author != nil {
		author = xmlEscape(*book.Author)
	}
	language := "zh"
	if book.Language != nil && *book.Language != "" {
		language = *book.Language
	}
	var manifestXML strings.Builder
	for _, item := range manifest {
		props := ""
		if item.properties != "" {
			props = ` properties="` + item.properties + `"`
		}
		manifestXML.WriteString(fmt.Sprintf(`<item id="%s" href="%s" media-type="%s"%s/>`,
			item.id, item.href, item.mediaType, props))
	}
	var spineXML strings.Builder
	for _, id := range spine {
		spineXML.WriteString(fmt.Sprintf(`<itemref idref="%s"/>`, id))
	}
	creator := ""
	if author != "" {
		creator = `<dc:creator>` + author + `</dc:creator>`
	}
	opf := `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">urn:bookdesk:mobi:` +
		xmlEscape(book.Title) + `</dc:identifier><dc:title>` + xmlEscape(book.Title) + `</dc:title><dc:language>` +
		xmlEscape(language) + `</dc:language>` +
		creator +
		`</metadata><manifest>` + manifestXML.String() + `</manifest><spine>` + spineXML.String() + `</spine></package>`
	if err := writeEpubFile(w, "book.opf", opf); err != nil {
		return nil, err
	}

	if err := w.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func imageMediaType(ext string) string {
	switch ext {
	case "png":
		return "image/png"
	case "gif":
		return "image/gif"
	case "bmp":
		return "image/bmp"
	case "svg":
		return "image/svg+xml"
	}
	return "image/jpeg"
}

func writeEpubFile(w *zip.Writer, name, content string) error {
	f, err := w.Create(name)
	if err != nil {
		return err
	}
	_, err = f.Write([]byte(content))
	return err
}

func writeEpubBytes(w *zip.Writer, name string, content []byte) error {
	f, err := w.Create(name)
	if err != nil {
		return err
	}
	_, err = f.Write(content)
	return err
}

func sortU32(ids []uint32) {
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
}

// ConvertFile 读入 MOBI/AZW3 文件并转成 EPUB 字节流。
func ConvertFile(path string) ([]byte, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	book, err := ConvertData(data)
	if err != nil {
		return nil, err
	}
	return BuildEpub(book)
}
