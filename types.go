package main

// 前端与 Go 之间传递的类型。JSON 字段名沿用前端已有的命名，
// 这样 src/mygo.ts 重新生成后前端不用改调用。

type Book struct {
	ID           string  `json:"id"`
	Title        string  `json:"title"`
	Author       *string `json:"author"`
	Language     *string `json:"language"`
	CoverRelPath *string `json:"coverRelPath"`
	EpubRelPath  string  `json:"epubRelPath"`
	Collection   *string `json:"collection"`
	ImportedAt   int64   `json:"importedAt"`
}

type UpdateBookInput struct {
	ID         string  `json:"id"`
	Title      string  `json:"title"`
	Author     *string `json:"author"`
	Collection *string `json:"collection"`
}

type ImportError struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

type ImportResult struct {
	Books  []Book        `json:"books"`
	Errors []ImportError `json:"errors"`
}

// ImportFolderResult 是一次文件夹导入的结果。Scanned 是找到的 EPUB 数，
// Skipped 是书名、作者和文件大小都和书架上的书相同的数量。
type ImportFolderResult struct {
	Books     []Book        `json:"books"`
	Errors    []ImportError `json:"errors"`
	Scanned   int64         `json:"scanned"`
	Skipped   int64         `json:"skipped"`
	Cancelled bool          `json:"cancelled"`
}

type ImportProgress struct {
	Done  int64  `json:"done"`
	Total int64  `json:"total"`
	Title string `json:"title"`
}

type BookLocation struct {
	BookID     string  `json:"bookId"`
	CFI        *string `json:"cfi"`
	SpineIndex int64   `json:"spineIndex"`
	Href       *string `json:"href"`
	PageLabel  *string `json:"pageLabel"`
	CharOffset *int64  `json:"charOffset"`
}

type Highlight struct {
	ID        string       `json:"id"`
	BookID    string       `json:"bookId"`
	Location  BookLocation `json:"location"`
	Text      string       `json:"text"`
	Color     string       `json:"color"`
	CreatedAt int64        `json:"createdAt"`
	// Comment 是读者给这条划线写下的评论；没有评论时为 NULL。
	Comment *string `json:"comment"`
}

type Card struct {
	ID            string        `json:"id"`
	Type          string        `json:"type"`
	Title         *string       `json:"title"`
	Body          *string       `json:"body"`
	Quote         *string       `json:"quote"`
	QuoteLocation *BookLocation `json:"quoteLocation"`
	ImageRelPath  *string       `json:"imageRelPath"`
	SourceBookID  *string       `json:"sourceBookId"`
	CharacterName *string       `json:"characterName"`
	Origin        *string       `json:"origin"`
	CreatedAt     int64         `json:"createdAt"`
	UpdatedAt     int64         `json:"updatedAt"`
}

// BoardData 是一块画布的完整状态；画布服务叫 Board，两个名字不能撞。
type BoardData struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	ViewportJSON string `json:"viewportJson"`
	NodesJSON    string `json:"nodesJson"`
	EdgesJSON    string `json:"edgesJson"`
	UpdatedAt    int64  `json:"updatedAt"`
}

type BoardSummary struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Folder    *string  `json:"folder"`
	BookIDs   []string `json:"bookIds"`
	UpdatedAt int64    `json:"updatedAt"`
}

type SearchHit struct {
	BookID     string       `json:"bookId"`
	Title      string       `json:"title"`
	Location   BookLocation `json:"location"`
	Snippet    string       `json:"snippet"`
	Highlights [][2]int64   `json:"highlights"`
}

type ChapterText struct {
	SpineIndex int64   `json:"spineIndex"`
	Href       *string `json:"href"`
	Text       string  `json:"text"`
}

type SaveCardInput struct {
	ID            *string       `json:"id"`
	Type          string        `json:"type"`
	Title         *string       `json:"title"`
	Body          *string       `json:"body"`
	Quote         *string       `json:"quote"`
	QuoteLocation *BookLocation `json:"quoteLocation"`
	ImageRelPath  *string       `json:"imageRelPath"`
	SourceBookID  *string       `json:"sourceBookId"`
	CharacterName *string       `json:"characterName"`
	Origin        *string       `json:"origin"`
}

type SaveHighlightInput struct {
	ID       *string      `json:"id"`
	BookID   string       `json:"bookId"`
	Location BookLocation `json:"location"`
	Text     string       `json:"text"`
	Color    *string      `json:"color"`
}

// ---------- 人物与 AI ----------

type Character struct {
	ID           string  `json:"id"`
	BookID       string  `json:"bookId"`
	Name         string  `json:"name"`
	Description  *string `json:"description"`
	ImageRelPath *string `json:"imageRelPath"`
	CreatedAt    int64   `json:"createdAt"`
}

type SaveCharacterInput struct {
	ID           *string `json:"id"`
	BookID       string  `json:"bookId"`
	Name         string  `json:"name"`
	Description  *string `json:"description"`
	ImageRelPath *string `json:"imageRelPath"`
}

type AiStatus struct {
	HasKey        bool   `json:"hasKey"`
	Model         string `json:"model"`
	BaseURL       string `json:"baseUrl"`
	Engine        string `json:"engine"`
	AgentCommand  string `json:"agentCommand"`
	AgentRunning  bool   `json:"agentRunning"`
	AgentName     string `json:"agentName"`
	OpenAIModel   string `json:"openAIModel"`
	OpenAIBaseURL string `json:"openAIBaseURL"`
	HasOpenAIKey  bool   `json:"hasOpenAIKey"`
}

// AcpUpdate 是外部 Agent 的流式输出，按 turnId 对应到前端那一次提问。
type AcpUpdate struct {
	TurnID string `json:"turnId"`
	Kind   string `json:"kind"`
	Text   string `json:"text"`
}

type AgentTest struct {
	OK      bool   `json:"ok"`
	Name    string `json:"name"`
	Message string `json:"message"`
}

// TestReply 是 HTTP 通道（内置 API / OpenAI 兼容）的测连接结果。
type TestReply struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

// AgentCandidate 是设置页里可以点选的已知 ACP Agent。
type AgentCandidate struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Command string `json:"command"`
	State   string `json:"state"`
	Detail  string `json:"detail"`
}

type ChatInput struct {
	BookID               string  `json:"bookId"`
	BookTitle            string  `json:"bookTitle"`
	CharacterName        string  `json:"characterName"`
	CharacterDescription *string `json:"characterDescription"`
	Question             string  `json:"question"`
	VisibleText          string  `json:"visibleText"`
	ChapterTitle         *string `json:"chapterTitle"`
	CurrentSpineIndex    int64   `json:"currentSpineIndex"`
	AllowFuture          bool    `json:"allowFuture"`
	TurnID               string  `json:"turnId"`
	SessionKey           string  `json:"sessionKey"`
}

type ChatReply struct {
	OK      bool   `json:"ok"`
	Text    string `json:"text"`
	Message string `json:"message"`
}

// SelectionAskInput 是划选一段文字后「问 AI / 解释 / 翻译」的请求。
// 和人物对话一样，只带当前可见页和已读范围内的片段，不把整本书发出去。
// Detailed 是「再详细讲讲」：放宽回答长度限制，内置 API 换更高的 effort。
type SelectionAskInput struct {
	BookID            string  `json:"bookId"`
	BookTitle         string  `json:"bookTitle"`
	Mode              string  `json:"mode"`
	Selection         string  `json:"selection"`
	Question          string  `json:"question"`
	VisibleText       string  `json:"visibleText"`
	ChapterTitle      *string `json:"chapterTitle"`
	CurrentSpineIndex int64   `json:"currentSpineIndex"`
	AllowFuture       bool    `json:"allowFuture"`
	Detailed          bool    `json:"detailed"`
	TurnID            string  `json:"turnId"`
	SessionKey        string  `json:"sessionKey"`
}

type WordLookupInput struct {
	Word      string  `json:"word"`
	Sentence  *string `json:"sentence"`
	BookTitle *string `json:"bookTitle"`
	TurnID    string  `json:"turnId"`
}

// DiagramBookContext 是多书图解分析中单本书的已读上下文定位。
type DiagramBookContext struct {
	BookID            string  `json:"bookId"`
	BookTitle         string  `json:"bookTitle"`
	VisibleText       string  `json:"visibleText"`
	ChapterTitle      *string `json:"chapterTitle"`
	CurrentSpineIndex int64   `json:"currentSpineIndex"`
}

// DiagramInput 是一次手绘动态图解生成或微调请求。
// 支持单书（BookID）或多书（Books），每本书各自遵守防剧透已读范围约束；
// ExistingScript 非空时基于已有剧本微调；CheckFeedback 非空时为自动修复轮。
type DiagramInput struct {
	Prompt            string               `json:"prompt"`
	BookID            string               `json:"bookId"`
	BookTitle         string               `json:"bookTitle"`
	Books             []DiagramBookContext `json:"books"`
	Selection         string               `json:"selection"`
	Explanation       string               `json:"explanation"`
	CardContext       string               `json:"cardContext"`
	VisibleText       string               `json:"visibleText"`
	ChapterTitle      *string              `json:"chapterTitle"`
	CurrentSpineIndex int64                `json:"currentSpineIndex"`
	AllowFuture       bool                 `json:"allowFuture"`
	ExistingScript    string               `json:"existingScript"`
	CheckFeedback     string               `json:"checkFeedback"`
	TurnID            string               `json:"turnId"`
}

// OpenFileEvent 把 Finder 双击打开的文件交给前端导入。
type OpenFileEvent struct {
	Path string `json:"path"`
}

// ImportedNote 是从用户自己的笔记文件里读出来的一条划线或想法。
// 只读本地文件，不联网；匹配到书库里的书时带上位置，方便以后跳回原文。
type ImportedNote struct {
	BookID    *string       `json:"bookId"`
	BookTitle string        `json:"bookTitle"`
	Author    *string       `json:"author"`
	Chapter   *string       `json:"chapter"`
	Quote     string        `json:"quote"`
	Note      *string       `json:"note"`
	Location  *BookLocation `json:"location"`
}

type ImportNotesResult struct {
	Notes   []ImportedNote `json:"notes"`
	Total   int64          `json:"total"`
	Skipped int64          `json:"skipped"`
	Errors  []ImportError  `json:"errors"`
}

// ShareCardInput 是一张划线分享卡要画的内容。
// IncludeNote 为 false 时，即使 Note 里有文字也不会画上去。
type ShareCardInput struct {
	Quote       string `json:"quote"`
	Note        string `json:"note"`
	IncludeNote bool   `json:"includeNote"`
	Title       string `json:"title"`
	Author      string `json:"author"`
	Chapter     string `json:"chapter"`
	Color       string `json:"color"`
	Template    string `json:"template"`
	Ratio       string `json:"ratio"`
}

// ShareCardImage 是渲染好的 PNG。只在本机生成，不上传。
type ShareCardImage struct {
	PNGBase64 string `json:"pngBase64"`
	Width     int64  `json:"width"`
	Height    int64  `json:"height"`
}

// ShareFileResult 是用户保存文件的结果。取消对话框时 Cancelled 为 true，Path 为空。
type ShareFileResult struct {
	Path      string `json:"path"`
	Cancelled bool   `json:"cancelled"`
}

// BookShareItem 是一本书可以放进公开页的一条划线。
// Note 是读者自己的笔记，只在本机的选择界面里出现；导出时默认不带上。
type BookShareItem struct {
	ID        string `json:"id"`
	Quote     string `json:"quote"`
	Chapter   string `json:"chapter"`
	Color     string `json:"color"`
	Note      string `json:"note"`
	CreatedAt int64  `json:"createdAt"`
}

// BookShareList 是导出前给用户看的一本书：元数据，加上可勾选的划线。
type BookShareList struct {
	BookID   string          `json:"bookId"`
	Title    string          `json:"title"`
	Author   string          `json:"author"`
	Language string          `json:"language"`
	Items    []BookShareItem `json:"items"`
}

// BookExportChoice 是用户勾选的一条。IncludeNote 默认应为 false。
type BookExportChoice struct {
	ID          string `json:"id"`
	IncludeNote bool   `json:"includeNote"`
}

// BookExportInput 是一次导出。Items 为空时只导出书名和作者，不带任何划线或笔记。
type BookExportInput struct {
	BookID string             `json:"bookId"`
	Items  []BookExportChoice `json:"items"`
}

// ImageStatus 是设置页「生成图片」一节的当前配置。
type ImageStatus struct {
	HasKey  bool   `json:"hasKey"`
	Model   string `json:"model"`
	BaseURL string `json:"baseUrl"`
}

// ImageTest 是设置页「检测连接」的结果。
type ImageTest struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

// GenerateImageInput 是一次 AI 画图。Size 是「宽x高」，Quality 取低/中/高。
type GenerateImageInput struct {
	Prompt  string `json:"prompt"`
	Size    string `json:"size"`
	Quality string `json:"quality"`
}

// GeneratedImage 是生成结果：图片已经存进本机 images/ 目录。
type GeneratedImage struct {
	RelPath string `json:"relPath"`
}

// BackupInfo 是一份数据库快照的元信息。
type BackupInfo struct {
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	ModTime int64  `json:"modTime"`
}

// CleanupResult 是清理未使用本地资源的结果。
type CleanupResult struct {
	Removed    int64 `json:"removed"`
	FreedBytes int64 `json:"freedBytes"`
}

// Bookmark 是读者在全屏阅读里打下的页级书签。
type Bookmark struct {
	ID         string  `json:"id"`
	BookID     string  `json:"bookId"`
	CFI        string  `json:"cfi"`
	SpineIndex int64   `json:"spineIndex"`
	PageLabel  *string `json:"pageLabel"`
	Excerpt    *string `json:"excerpt"`
	CreatedAt  int64   `json:"createdAt"`
}

type SaveBookmarkInput struct {
	BookID     string  `json:"bookId"`
	CFI        string  `json:"cfi"`
	SpineIndex int64   `json:"spineIndex"`
	PageLabel  *string `json:"pageLabel"`
	Excerpt    *string `json:"excerpt"`
}

// UpdateCheckResult 是用户手动点击「检查更新」后的版本对比结果。
type UpdateCheckResult struct {
	CurrentVersion string `json:"currentVersion"`
	LatestVersion  string `json:"latestVersion"`
	HasUpdate      bool   `json:"hasUpdate"`
	ReleaseURL     string `json:"releaseUrl"`
	ReleaseNotes   string `json:"releaseNotes"`
}
