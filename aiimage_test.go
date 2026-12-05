package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 画一张 8x8 的纯色 PNG，base64 之后当假响应。
func testPNGBase64(t *testing.T) string {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, 8, 8))
	for y := 0; y < 8; y++ {
		for x := 0; x < 8; x++ {
			img.Set(x, y, color.RGBA{R: 47, G: 107, B: 82, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

func setUpImagesTest(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	resetTestDB()
	userDataDir = dir
	booksDir = filepath.Join(dir, "books")
	imagesDir = filepath.Join(dir, "images")
	if err := ensureDir(booksDir); err != nil {
		t.Fatal(err)
	}
	if err := ensureDir(imagesDir); err != nil {
		t.Fatal(err)
	}
	if err := openDB(); err != nil {
		t.Fatalf("openDB: %v", err)
	}
}

// 生成出来的 PNG 要落进本机 images/ 目录，请求里带上模型、尺寸和质量。
func TestImagesGenerateWritesPNG(t *testing.T) {
	setUpImagesTest(t)
	var gotAuth, gotModel, gotSize, gotQuality string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		var body struct {
			Model   string `json:"model"`
			Prompt  string `json:"prompt"`
			Size    string `json:"size"`
			Quality string `json:"quality"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		gotModel = body.Model
		gotSize = body.Size
		gotQuality = body.Quality
		w.Header().Set("content-type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]string{{"b64_json": testPNGBase64(t)}},
		})
	}))
	defer srv.Close()

	originalKey := openAIKeyReader
	openAIKeyReader = func() *string { key := "sk-test"; return &key }
	defer func() { openAIKeyReader = originalKey }()
	setSetting(settingImageModel, defaultImageModel)
	setSetting(settingImageBaseURL, srv.URL)

	result, err := (Images{}).Generate(context.Background(), GenerateImageInput{
		Prompt: "水墨风格的书签，一只猫", Size: "1536x1024", Quality: "medium",
	})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if !strings.HasPrefix(result.RelPath, "images/ai-") || !strings.HasSuffix(result.RelPath, ".png") {
		t.Fatalf("unexpected relPath: %q", result.RelPath)
	}
	png, err := os.ReadFile(filepath.Join(imagesDir, filepath.Base(result.RelPath)))
	if err != nil {
		t.Fatalf("generated file missing: %v", err)
	}
	if !pngHasSignature(png) {
		t.Fatal("generated file is not a PNG")
	}
	if gotAuth != "Bearer sk-test" {
		t.Fatalf("Authorization header wrong: %q", gotAuth)
	}
	if gotModel != defaultImageModel || gotSize != "1536x1024" || gotQuality != "medium" {
		t.Fatalf("request body wrong: model=%q size=%q quality=%q", gotModel, gotSize, gotQuality)
	}
}

func pngHasSignature(data []byte) bool {
	return len(data) >= 8 && bytes.Equal(data[:4], []byte{0x89, 'P', 'N', 'G'})
}

// 生成需要先配 Key；没配就明确提示，而不是发一个没有 Key 的请求。
func TestImagesGenerateRequiresKey(t *testing.T) {
	setUpImagesTest(t)
	originalKey := openAIKeyReader
	openAIKeyReader = func() *string { return nil }
	defer func() { openAIKeyReader = originalKey }()

	_, err := (Images{}).Generate(context.Background(), GenerateImageInput{Prompt: "一只猫"})
	if err == nil || !strings.Contains(err.Error(), "OpenAI API Key") {
		t.Fatalf("expected a friendly key error, got %v", err)
	}
}

// 审核没过和 401 要给用户看得懂的说法。
func TestImagesGenerateReportsErrors(t *testing.T) {
	setUpImagesTest(t)
	originalKey := openAIKeyReader
	openAIKeyReader = func() *string { key := "sk-test"; return &key }
	defer func() { openAIKeyReader = originalKey }()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"error": map[string]string{"message": "请求被拦下", "code": "moderation_blocked"},
		})
	}))
	defer srv.Close()
	setSetting(settingImageBaseURL, srv.URL)

	_, err := (Images{}).Generate(context.Background(), GenerateImageInput{Prompt: "一只猫"})
	if err == nil || !strings.Contains(err.Error(), "审核") {
		t.Fatalf("expected a moderation hint, got %v", err)
	}
}

// 检测连接走 GET /models，不花钱。
func TestImagesTestConnection(t *testing.T) {
	setUpImagesTest(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" || r.Method != http.MethodGet {
			t.Errorf("expected GET /models, got %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer sk-test" {
			t.Errorf("missing bearer key")
		}
		w.Header().Set("content-type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"data": []any{}})
	}))
	defer srv.Close()
	setSetting(settingImageBaseURL, srv.URL)

	originalKey := openAIKeyReader
	openAIKeyReader = func() *string { key := "sk-test"; return &key }
	defer func() { openAIKeyReader = originalKey }()

	result, err := (Images{}).TestConnection(context.Background())
	if err != nil {
		t.Fatalf("TestConnection: %v", err)
	}
	if !result.OK || !strings.Contains(result.Message, "已连上") {
		t.Fatalf("expected success, got %+v", result)
	}
}

// 坏的字体名要在存储前剥掉能破坏 CSS 的字符。
func TestReadingSettingsNormalizeFontFamily(t *testing.T) {
	s := normalizeReadingSettings(ReadingSettings{
		Theme:      "paper",
		FontSize:   17,
		LineHeight: 1.95,
		FontFamily: `Hiragino"; } body { display:none`,
	})
	if strings.ContainsAny(s.FontFamily, "\"'`\\;{}<>") {
		t.Fatalf("font family kept characters that could break CSS: %q", s.FontFamily)
	}
	if normalizeReadingSettings(ReadingSettings{FontSize: 17}).FontFamily != "" {
		t.Fatal("empty font family should stay empty")
	}
}
