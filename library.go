package main

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"bookdesk/internal/mobi"

	"github.com/egoist/mygo"
)

func convertMobiFile(path string) ([]byte, error) {
	out, err := mobi.ConvertFile(path)
	if errors.Is(err, mobi.ErrEncrypted) {
		return nil, errEncrypted
	}
	return out, err
}

// Library 负责导入、读取和 books:// 协议。
type Library struct{}

var (
	userDataDir string
	booksDir    string
	imagesDir   string
)

func initPaths() error {
	dir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		return err
	}
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		return err
	}
	return ensureDir(imagesDir)
}

func emitProgress(win *mygo.Window, done, total int64, title string) {
	if win == nil {
		return
	}
	_ = importProgressEvent.Emit(win, ImportProgress{Done: done, Total: total, Title: title})
}

func (Library) PickAndImport(ctx context.Context) (ImportResult, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: mygo.CallerWindow(ctx),
		Title:  "选择电子书",
		Filters: []mygo.FileFilter{{
			Name:       "电子书",
			Extensions: []string{"epub", "mobi", "azw3"},
		}},
		Multiple: true,
	})
	if err != nil {
		return ImportResult{}, err
	}
	if len(paths) == 0 {
		return ImportResult{Books: []Book{}, Errors: []ImportError{}}, nil
	}
	return importPaths(ctx, paths)
}

func (Library) ImportPaths(ctx context.Context, paths []string) (ImportResult, error) {
	return importPaths(ctx, paths)
}

// TakePendingOpenFiles 取出冷启动阶段在前端挂载前收到的打开文件路径，并标记前端已就绪。
func (Library) TakePendingOpenFiles(ctx context.Context) ([]string, error) {
	return takePendingOpenFiles(), nil
}

func importPaths(ctx context.Context, paths []string) (ImportResult, error) {
	return importPathsFor(mygo.CallerWindow(ctx), paths)
}

// PickAndImportFolder 选一个文件夹，把里面（含子文件夹）的电子书一次导入。
func (Library) PickAndImportFolder(ctx context.Context) (ImportFolderResult, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:      mygo.CallerWindow(ctx),
		Title:       "选择放电子书的文件夹",
		ButtonLabel: "导入这个文件夹",
		Directory:   true,
	})
	if err != nil {
		return ImportFolderResult{}, err
	}
	if len(paths) == 0 {
		return ImportFolderResult{Books: []Book{}, Errors: []ImportError{}, Cancelled: true}, nil
	}
	return importFolderFor(mygo.CallerWindow(ctx), paths[0])
}

// ImportFolder 给自动化测试和以后的拖拽入口用。
func (Library) ImportFolder(ctx context.Context, dir string) (ImportFolderResult, error) {
	return importFolderFor(mygo.CallerWindow(ctx), dir)
}

const maxFolderEpubs = 500

func importFolderFor(win *mygo.Window, dir string) (ImportFolderResult, error) {
	result := ImportFolderResult{Books: []Book{}, Errors: []ImportError{}}
	files, err := collectEpubFiles(dir)
	if err != nil {
		return result, err
	}
	result.Scanned = int64(len(files))
	existing, err := existingBookKeys()
	if err != nil {
		return result, err
	}
	total := int64(len(files))
	for i, path := range files {
		emitProgress(win, int64(i), total, baseName(path))
		info, err := os.Stat(path)
		if err != nil {
			result.Errors = append(result.Errors, ImportError{Path: path, Message: importErrorMessage(err)})
			continue
		}
		parsed, epubBytes, err := parseBookFile(path)
		if err != nil {
			result.Errors = append(result.Errors, ImportError{Path: path, Message: importErrorMessage(err)})
			continue
		}
		// 去重按落库后的 book.epub 大小算：EPUB 与源文件相同，
		// MOBI/AZW3 用转换后的字节数，重复导入同一文件能正确跳过。
		dedupSize := info.Size()
		if epubBytes != nil {
			dedupSize = int64(len(epubBytes))
		}
		dedupKey := bookDedupKey(parsed.Title, parsed.Author, dedupSize)
		if existing[dedupKey] {
			// 书架里已经有一本同名同作者、大小也一样的书：直接跳过，不再落盘和建索引。
			result.Skipped++
			emitProgress(win, int64(i+1), total, parsed.Title)
			continue
		}
		book, err := saveParsedBook(path, epubBytes, parsed)
		if err != nil {
			result.Errors = append(result.Errors, ImportError{Path: path, Message: importErrorMessage(err)})
			continue
		}
		existing[dedupKey] = true
		result.Books = append(result.Books, book)
		emitProgress(win, int64(i+1), total, book.Title)
	}
	return result, nil
}

// collectEpubFiles 递归找 .epub/.mobi/.azw3，跳过隐藏文件和符号链接，最多 500 本。
func collectEpubFiles(root string) ([]string, error) {
	info, err := os.Stat(root)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("不是文件夹：%s", root)
	}
	files := make([]string, 0, 16)
	err = filepath.WalkDir(root, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			// 无权限或损坏的子目录直接跳过，不要中止整批导入。
			if path == root {
				return walkErr
			}
			return nil
		}
		name := entry.Name()
		if entry.IsDir() {
			if path != root && strings.HasPrefix(name, ".") {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.HasPrefix(name, ".") || !entry.Type().IsRegular() {
			return nil
		}
		switch extensionLower(name) {
		case ".epub", ".mobi", ".azw3":
		default:
			return nil
		}
		files = append(files, path)
		if len(files) >= maxFolderEpubs {
			return filepath.SkipAll
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Strings(files)
	return files, nil
}

func epubFileSize(book Book) int64 {
	info, err := os.Stat(filepath.Join(booksDir, book.ID, "book.epub"))
	if err != nil {
		return 0
	}
	return info.Size()
}

func existingBookKeys() (map[string]bool, error) {
	books, err := listBooks()
	if err != nil {
		return nil, err
	}
	keys := make(map[string]bool, len(books))
	for _, book := range books {
		keys[bookDedupKey(book.Title, book.Author, epubFileSize(book))] = true
	}
	return keys, nil
}

func bookDedupKey(title string, author *string, size int64) string {
	authorKey := ""
	if author != nil {
		authorKey = normalizeTitle(*author)
	}
	return fmt.Sprintf("%s\x00%s\x00%d", normalizeTitle(title), authorKey, size)
}

func importPathsFor(win *mygo.Window, paths []string) (ImportResult, error) {
	books := make([]Book, 0, len(paths))
	errs := make([]ImportError, 0)
	total := int64(len(paths))
	for i, path := range paths {
		emitProgress(win, int64(i), total, baseName(path))
		book, err := importOne(path)
		if err != nil {
			errs = append(errs, ImportError{Path: path, Message: importErrorMessage(err)})
			continue
		}
		books = append(books, book)
		emitProgress(win, int64(i+1), total, book.Title)
	}
	return ImportResult{Books: books, Errors: errs}, nil
}

func importErrorMessage(err error) string {
	switch err {
	case errEncrypted:
		return "不支持加密的电子书（DRM）"
	case errNotEpub:
		return "不是支持的电子书文件（EPUB、MOBI、AZW3）"
	case mobi.ErrBadMobi:
		return "不是有效的 MOBI / AZW3 文件"
	case errMissingContainer, errMissingOPF:
		return "EPUB 结构不完整，找不到书籍内容"
	}
	if os.IsNotExist(err) {
		return "文件不存在"
	}
	if os.IsPermission(err) {
		return "没有权限读取该文件"
	}
	return "导入失败"
}

// parseBookFile 按扩展名解析书籍文件。MOBI/AZW3 转成 EPUB 字节流后直接在内存解析，
// 第二个返回值是转换出的 EPUB（落库用）；EPUB 时第二个返回值为 nil，直接落原文件。
func parseBookFile(path string) (*epubParsed, []byte, error) {
	switch extensionLower(path) {
	case ".epub":
		parsed, err := parseEpub(path)
		return parsed, nil, err
	case ".mobi", ".azw3", ".prc", ".azw":
		epubBytes, err := convertMobiFile(path)
		if err != nil {
			return nil, nil, err
		}
		parsed, err := parseEpubBytes(epubBytes)
		if err != nil {
			return nil, nil, err
		}
		return parsed, epubBytes, nil
	}
	return nil, nil, errNotEpub
}

// importOne 导入单个文件并落库。MOBI/AZW3 落库的是转换后的 EPUB，
// 阅读体验和 EPUB 完全一致。
func importOne(path string) (Book, error) {
	parsed, epubBytes, err := parseBookFile(path)
	if err != nil {
		return Book{}, err
	}
	return saveParsedBook(path, epubBytes, parsed)
}

func saveParsedBook(path string, epubBytes []byte, parsed *epubParsed) (Book, error) {
	id := newID("book")
	bookDir := filepath.Join(booksDir, id)
	if err := ensureDir(bookDir); err != nil {
		return Book{}, err
	}
	ok := false
	defer func() {
		if !ok {
			_ = os.RemoveAll(bookDir)
		}
	}()

	destEpub := filepath.Join(bookDir, "book.epub")
	if epubBytes != nil {
		if err := writeFile(destEpub, epubBytes); err != nil {
			return Book{}, err
		}
	} else if err := copyFile(path, destEpub); err != nil {
		return Book{}, err
	}

	var coverRel *string
	if parsed.CoverBytes != nil {
		ext := parsed.CoverExt
		if ext == "" {
			ext = "jpg"
		}
		coverName := "cover." + ext
		if err := writeFile(filepath.Join(bookDir, coverName), parsed.CoverBytes); err != nil {
			return Book{}, err
		}
		rel := fmt.Sprintf("books/%s/%s", id, coverName)
		coverRel = &rel
	}

	book := Book{
		ID:           id,
		Title:        parsed.Title,
		Author:       parsed.Author,
		Language:     parsed.Language,
		CoverRelPath: coverRel,
		EpubRelPath:  fmt.Sprintf("books/%s/book.epub", id),
		ImportedAt:   nowSeconds(),
	}
	chapters := make([]ChapterRow, len(parsed.Chapters))
	for i, ch := range parsed.Chapters {
		chapters[i] = ChapterRow{SpineIndex: ch.SpineIndex, Href: ch.Href, Text: ch.Text}
	}
	if err := insertBookWithChapters(book, chapters); err != nil {
		return Book{}, err
	}
	ok = true
	return book, nil
}

// textIndexVersion 是正文索引的版本。2 起目录页、封面页、扉页不再
// 进搜索索引；3 起原子替换正文，并重试之前未完整建立的索引。
const textIndexVersion = "3"

func migrateTextIndex() error {
	current, err := getSetting("text.version")
	if err != nil {
		return err
	}
	if current != nil && *current == textIndexVersion {
		return nil
	}
	books, err := listBooks()
	if err != nil {
		return err
	}
	var failures []error
	for _, book := range books {
		parsed, err := parseEpub(filepath.Join(booksDir, book.ID, "book.epub"))
		if err != nil {
			failures = append(failures, fmt.Errorf("解析 %s: %w", book.ID, err))
			continue
		}
		chapters := make([]ChapterRow, len(parsed.Chapters))
		for i, ch := range parsed.Chapters {
			chapters[i] = ChapterRow{SpineIndex: ch.SpineIndex, Href: ch.Href, Text: ch.Text}
		}
		if err := insertChapters(book.ID, chapters); err != nil {
			failures = append(failures, fmt.Errorf("更新 %s 的索引: %w", book.ID, err))
		}
	}
	if len(failures) > 0 {
		return errors.Join(failures...)
	}
	return setSetting("text.version", textIndexVersion)
}

func (Library) List(ctx context.Context) ([]Book, error) {
	return listBooks()
}

// DeleteBook 从书架删除一本书：正文索引、划线、阅读进度一并清掉，
// books/<id> 目录整个移除；引用这本书的摘录卡片保留。
func (Library) DeleteBook(ctx context.Context, bookID string) error {
	return deleteBook(bookID)
}

// SetCollection 把一本书放进书架收藏；空字符串表示移出收藏。
func (Library) SetCollection(ctx context.Context, bookID, collection string) error {
	return setBookCollection(bookID, collection)
}

// UpdateBook 修改书名、作者与合集；不修改原书文件。
func (Library) UpdateBook(ctx context.Context, input UpdateBookInput) (Book, error) {
	updated, err := updateBookMeta(input)
	if err != nil {
		return Book{}, err
	}
	if updated == nil {
		return Book{}, fmt.Errorf("找不到这本书")
	}
	return *updated, nil
}

// PickAndSetCover 选择一张本地图片替换书籍封面；取消选择时返回 nil。
func (Library) PickAndSetCover(ctx context.Context, bookID string) (*Book, error) {
	if !isSafeID(bookID) {
		return nil, fmt.Errorf("无效的书籍 ID")
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:  mygo.CallerWindow(ctx),
		Title:   "选择书籍封面",
		Filters: []mygo.FileFilter{{Name: "图片", Extensions: []string{"png", "jpg", "jpeg", "gif", "webp"}}},
	})
	if err != nil {
		return nil, err
	}
	if len(paths) == 0 {
		return nil, nil
	}
	return setBookCoverFromFile(bookID, paths[0])
}

func setBookCoverFromFile(bookID, srcPath string) (*Book, error) {
	if !isSafeID(bookID) {
		return nil, fmt.Errorf("无效的书籍 ID")
	}
	book, err := getBook(bookID)
	if err != nil {
		return nil, err
	}
	if book == nil {
		return nil, fmt.Errorf("找不到这本书")
	}
	ext := extensionLower(srcPath)
	switch ext {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
	default:
		return nil, fmt.Errorf("不支持的封面图片格式")
	}
	bookDir := filepath.Join(booksDir, bookID)
	if err := ensureDir(bookDir); err != nil {
		return nil, err
	}
	coverName := fmt.Sprintf("cover-%d%s", time.Now().UnixMilli(), ext)
	destPath := filepath.Join(bookDir, coverName)
	if err := copyFile(srcPath, destPath); err != nil {
		return nil, err
	}
	rel := fmt.Sprintf("books/%s/%s", bookID, coverName)
	updated, err := setBookCoverPath(bookID, &rel)
	if err != nil {
		_ = os.Remove(destPath)
		return nil, err
	}
	if book.CoverRelPath != nil && *book.CoverRelPath != "" && *book.CoverRelPath != rel {
		_ = os.Remove(filepath.Join(userDataDir, *book.CoverRelPath))
	}
	return updated, nil
}

// ClearCover 移除书籍自定义或原有封面，恢复为纸质排版封面。
func (Library) ClearCover(ctx context.Context, bookID string) (Book, error) {
	if !isSafeID(bookID) {
		return Book{}, fmt.Errorf("无效的书籍 ID")
	}
	book, err := getBook(bookID)
	if err != nil {
		return Book{}, err
	}
	if book == nil {
		return Book{}, fmt.Errorf("找不到这本书")
	}
	updated, err := setBookCoverPath(bookID, nil)
	if err != nil {
		return Book{}, err
	}
	if book.CoverRelPath != nil && *book.CoverRelPath != "" {
		_ = os.Remove(filepath.Join(userDataDir, *book.CoverRelPath))
	}
	if updated == nil {
		return Book{}, fmt.Errorf("找不到这本书")
	}
	return *updated, nil
}

func (Library) ChapterText(ctx context.Context, bookID string, spineIndex int64) (*ChapterText, error) {
	return chapterText(bookID, spineIndex)
}

func (Library) EpubURL(ctx context.Context, bookID string) (string, error) {
	return "books://localhost/epub/" + bookID, nil
}

func (Library) EpubBase64(ctx context.Context, bookID string) (string, error) {
	book, err := getBook(bookID)
	if err != nil {
		return "", err
	}
	if book == nil {
		return "", fmt.Errorf("book not found")
	}
	data, err := readFileLimit(filepath.Join(userDataDir, book.EpubRelPath), 256*1024*1024)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(data), nil
}

func (Library) CoverURL(ctx context.Context, bookID string) (string, error) {
	book, err := getBook(bookID)
	if err != nil {
		return "", err
	}
	if book == nil || book.CoverRelPath == nil {
		return "", nil
	}
	return "books://localhost/cover/" + bookID, nil
}

func (Library) PickImage(ctx context.Context) (string, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:  mygo.CallerWindow(ctx),
		Title:   "选择图片",
		Filters: []mygo.FileFilter{{Name: "图片", Extensions: []string{"png", "jpg", "jpeg", "gif", "webp"}}},
	})
	if err != nil {
		return "", err
	}
	if len(paths) == 0 {
		return "", nil
	}
	path := paths[0]
	ext := extensionLower(path)
	if ext == "" {
		ext = ".png"
	}
	name := newID("image") + ext
	if err := copyFile(path, filepath.Join(imagesDir, name)); err != nil {
		return "", err
	}
	return "images/" + name, nil
}

// ---------- books:// 协议 ----------

func mimeFor(relPath string) string {
	switch extensionLower(relPath) {
	case ".epub":
		return "application/epub+zip"
	case ".png":
		return "image/png"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".svg":
		return "image/svg+xml"
	}
	return "image/jpeg"
}

func respondFile(w http.ResponseWriter, r *http.Request, relPath string) {
	f, err := os.Open(filepath.Join(userDataDir, relPath))
	if err != nil {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.IsDir() || info.Size() > 256*1024*1024 {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", mimeFor(relPath))
	w.Header().Set("Cache-Control", "private, max-age=3600")
	http.ServeContent(w, r, filepath.Base(relPath), info.ModTime(), f)
}

func handleBooksProtocol(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	switch {
	case strings.HasPrefix(p, "/epub/"):
		id := strings.TrimPrefix(p, "/epub/")
		book, err := getBook(id)
		if err != nil || book == nil {
			http.Error(w, "book not found", http.StatusNotFound)
			return
		}
		respondFile(w, r, book.EpubRelPath)
	case strings.HasPrefix(p, "/cover/"):
		id := strings.TrimPrefix(p, "/cover/")
		book, err := getBook(id)
		if err != nil || book == nil {
			http.Error(w, "book not found", http.StatusNotFound)
			return
		}
		if book.CoverRelPath == nil {
			http.Error(w, "no cover", http.StatusNotFound)
			return
		}
		respondFile(w, r, *book.CoverRelPath)
	case strings.HasPrefix(p, "/image/"):
		name := strings.TrimPrefix(p, "/image/")
		if !isSafeID(name) {
			http.Error(w, "bad path", http.StatusBadRequest)
			return
		}
		respondFile(w, r, "images/"+name)
	default:
		http.Error(w, "not found", http.StatusNotFound)
	}
}
