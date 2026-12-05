package main

// aiimage.go 用 OpenAI 的 GPT Image 生成图片：POST /v1/images/generations。
// Key 放钥匙串，模型和地址存设置；生成的 PNG 落进本机数据目录的 images/，
// 和手动挑选的图片走同一条 books://localhost/image/ 通道，不上传到别处。
//
// 2026-11 现状：gpt-image-1 已停服，当前模型是 gpt-image-2.5-sunburst（精细）
// 和 gpt-image-2.5-flare（快速）；响应固定返回 base64，没有 URL 形式。

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

const (
	keyOpenAI           = "openai-api-key"
	settingImageModel   = "image.model"
	settingImageBaseURL = "image.baseUrl"
	defaultImageModel   = "gpt-image-2.5-sunburst"
	defaultImageBaseURL = "https://api.openai.com/v1"
)

// 挡一眼不认识的尺寸和质量，坏值回落到默认，别把参数原样发给 OpenAI。
var (
	imageSizes     = map[string]bool{"1024x1024": true, "1536x1024": true, "1024x1536": true}
	imageQualities = map[string]bool{"low": true, "medium": true, "high": true}
)

// Images 是服务类型。
type Images struct{}

func readOpenAIKey() *string {
	raw, err := mygo.Secrets.Get(keyOpenAI)
	if err != nil {
		return nil
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

// 生成图片时才读钥匙串；测试里可以换成桩。
var openAIKeyReader = readOpenAIKey

func imageConfig() (model, baseURL string) {
	model = readSetting(settingImageModel, defaultImageModel)
	baseURL = readSetting(settingImageBaseURL, defaultImageBaseURL)
	return model, strings.TrimRight(baseURL, "/")
}

func (Images) Status(ctx context.Context) (ImageStatus, error) {
	model, baseURL := imageConfig()
	return ImageStatus{
		HasKey:  openAIKeyReader() != nil,
		Model:   model,
		BaseURL: baseURL,
	}, nil
}

func (Images) SetKey(ctx context.Context, key string) error {
	trimmed := strings.TrimSpace(key)
	if trimmed == "" {
		return mygo.Secrets.Delete(keyOpenAI)
	}
	return mygo.Secrets.Set(keyOpenAI, []byte(trimmed))
}

func (Images) ClearKey(ctx context.Context) error {
	return mygo.Secrets.Delete(keyOpenAI)
}

func (Images) SetConfig(ctx context.Context, model, baseURL string) error {
	model = strings.TrimSpace(model)
	baseURL = strings.TrimSpace(baseURL)
	if model == "" {
		if err := deleteSetting(settingImageModel); err != nil {
			return err
		}
	} else if err := setSetting(settingImageModel, model); err != nil {
		return err
	}
	if baseURL == "" {
		return deleteSetting(settingImageBaseURL)
	}
	return setSetting(settingImageBaseURL, strings.TrimRight(baseURL, "/"))
}

// TestConnection 用 GET /models 验证 Key；不花钱，也能查到 401 / 组织验证之类的问题。
func (Images) TestConnection(ctx context.Context) (ImageTest, error) {
	key := openAIKeyReader()
	if key == nil {
		return ImageTest{OK: false, Message: "还没有配置 OpenAI API Key。"}, nil
	}
	_, baseURL := imageConfig()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/models", nil)
	if err != nil {
		return ImageTest{OK: false, Message: "准备请求失败。"}, nil
	}
	req.Header.Set("Authorization", "Bearer "+*key)
	resp, err := openAIClient.Do(req)
	if err != nil {
		return ImageTest{OK: false, Message: "连不上 OpenAI，请检查网络或设置里的 API 地址。"}, nil
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
	if resp.StatusCode == http.StatusOK {
		return ImageTest{OK: true, Message: "已连上 OpenAI。"}, nil
	}
	message := openaiErrorMessage(raw, resp.StatusCode)
	if resp.StatusCode == http.StatusForbidden {
		message += "（403 通常要先在 OpenAI 后台完成组织验证才能用 GPT Image。）"
	}
	return ImageTest{OK: false, Message: message}, nil
}

type openaiImageRequest struct {
	Model   string `json:"model"`
	Prompt  string `json:"prompt"`
	N       int    `json:"n"`
	Size    string `json:"size,omitempty"`
	Quality string `json:"quality,omitempty"`
}

type openaiImageResponse struct {
	Data []struct {
		B64JSON string `json:"b64_json"`
	} `json:"data"`
	Error *struct {
		Message string `json:"message"`
		Code    string `json:"code"`
	} `json:"error"`
}

var openAIClient = &http.Client{Timeout: 5 * time.Minute}

// openaiErrorMessage 把非 200 的响应转成给用户看的提示。
func openaiErrorMessage(raw []byte, status int) string {
	var payload openaiImageResponse
	if err := json.Unmarshal(raw, &payload); err == nil && payload.Error != nil {
		if payload.Error.Code == "moderation_blocked" {
			return "OpenAI 没有放行这张图（内容审核没过）：换个说法再试一次。"
		}
		if payload.Error.Message != "" {
			return "OpenAI 返回错误：" + payload.Error.Message
		}
	}
	if status == http.StatusUnauthorized {
		return "OpenAI 返回 401：检查设置里的 API Key。"
	}
	return fmt.Sprintf("OpenAI 返回错误（HTTP %d）。", status)
}

// Generate 生成一张 PNG，存进本机 images/ 目录，返回相对路径。
func (Images) Generate(ctx context.Context, input GenerateImageInput) (GeneratedImage, error) {
	prompt := strings.TrimSpace(input.Prompt)
	if prompt == "" {
		return GeneratedImage{}, fmt.Errorf("先写一句想画什么。")
	}
	size := input.Size
	if size == "" || !imageSizes[size] {
		size = "1024x1024"
	}
	quality := input.Quality
	if quality == "" || !imageQualities[quality] {
		quality = "medium"
	}
	key := openAIKeyReader()
	if key == nil {
		return GeneratedImage{}, fmt.Errorf("还没有配置 OpenAI API Key。点右上角的设置按钮，在「生成图片」里保存。")
	}
	model, baseURL := imageConfig()
	body, err := json.Marshal(openaiImageRequest{
		Model:   model,
		Prompt:  prompt,
		N:       1,
		Size:    size,
		Quality: quality,
	})
	if err != nil {
		return GeneratedImage{}, fmt.Errorf("准备请求失败。")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		baseURL+"/images/generations", bytes.NewReader(body))
	if err != nil {
		return GeneratedImage{}, fmt.Errorf("连不上 OpenAI，请检查网络或设置里的 API 地址。")
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set("Authorization", "Bearer "+*key)

	// 复杂提示词可能要一两分钟才出图。
	resp, err := openAIClient.Do(req)
	if err != nil {
		return GeneratedImage{}, fmt.Errorf("连不上 OpenAI，请检查网络或设置里的 API 地址。")
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024*1024))
	if err != nil {
		return GeneratedImage{}, fmt.Errorf("OpenAI 返回了无法解析的内容。")
	}
	if resp.StatusCode != http.StatusOK {
		return GeneratedImage{}, fmt.Errorf("%s", openaiErrorMessage(raw, resp.StatusCode))
	}
	var payload openaiImageResponse
	if err := json.Unmarshal(raw, &payload); err != nil {
		return GeneratedImage{}, fmt.Errorf("OpenAI 返回了无法解析的内容。")
	}
	if len(payload.Data) == 0 || payload.Data[0].B64JSON == "" {
		return GeneratedImage{}, fmt.Errorf("OpenAI 没有返回图片，请再试一次。")
	}
	png, err := base64.StdEncoding.DecodeString(payload.Data[0].B64JSON)
	if err != nil {
		return GeneratedImage{}, fmt.Errorf("OpenAI 返回了无法解析的图片。")
	}
	name := newID("ai") + ".png"
	if err := os.WriteFile(filepath.Join(imagesDir, name), png, 0o644); err != nil {
		return GeneratedImage{}, err
	}
	return GeneratedImage{RelPath: "images/" + name}, nil
}
