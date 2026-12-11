package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	appVersion           = "0.4.0"
	defaultReleaseAPIURL = "https://api.github.com/repos/DaviRain-Su/bookdesk/releases/latest"
	defaultReleasePage   = "https://github.com/DaviRain-Su/bookdesk/releases"
)

type semverParts struct {
	major int
	minor int
	patch int
	pre   string
}

func parseSemver(raw string) (semverParts, bool) {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(strings.TrimPrefix(s, "v"), "V")
	if idx := strings.IndexByte(s, '+'); idx >= 0 {
		s = s[:idx]
	}
	if s == "" {
		return semverParts{}, false
	}
	pre := ""
	if idx := strings.IndexByte(s, '-'); idx >= 0 {
		pre = s[idx+1:]
		s = s[:idx]
	}
	parts := strings.Split(s, ".")
	if len(parts) < 2 || len(parts) > 3 {
		return semverParts{}, false
	}
	maj, err := strconv.Atoi(parts[0])
	if err != nil || maj < 0 {
		return semverParts{}, false
	}
	min, err := strconv.Atoi(parts[1])
	if err != nil || min < 0 {
		return semverParts{}, false
	}
	pat := 0
	if len(parts) == 3 {
		pat, err = strconv.Atoi(parts[2])
		if err != nil || pat < 0 {
			return semverParts{}, false
		}
	}
	return semverParts{major: maj, minor: min, patch: pat, pre: pre}, true
}

// compareSemver 比较两个语义化版本号，a < b 返回 -1，a == b 返回 0，a > b 返回 1。
func compareSemver(a, b string) int {
	pa, okA := parseSemver(a)
	pb, okB := parseSemver(b)
	if !okA || !okB {
		sa := strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(a), "v"), "V")
		sb := strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(b), "v"), "V")
		if sa < sb {
			return -1
		}
		if sa > sb {
			return 1
		}
		return 0
	}
	if pa.major != pb.major {
		if pa.major < pb.major {
			return -1
		}
		return 1
	}
	if pa.minor != pb.minor {
		if pa.minor < pb.minor {
			return -1
		}
		return 1
	}
	if pa.patch != pb.patch {
		if pa.patch < pb.patch {
			return -1
		}
		return 1
	}
	if pa.pre == pb.pre {
		return 0
	}
	// 正式版 > 预发布版
	if pa.pre == "" {
		return 1
	}
	if pb.pre == "" {
		return -1
	}
	if pa.pre < pb.pre {
		return -1
	}
	return 1
}

func parseGitHubRelease(body []byte, currentVersion string) (UpdateCheckResult, error) {
	var payload struct {
		TagName string `json:"tag_name"`
		HTMLURL string `json:"html_url"`
		Body    string `json:"body"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return UpdateCheckResult{}, fmt.Errorf("解析版本信息失败: %w", err)
	}
	tag := strings.TrimSpace(payload.TagName)
	if tag == "" {
		return UpdateCheckResult{}, fmt.Errorf("未读取到最新版本号")
	}
	latest := strings.TrimPrefix(strings.TrimPrefix(tag, "v"), "V")
	releaseURL := strings.TrimSpace(payload.HTMLURL)
	if releaseURL == "" {
		releaseURL = defaultReleasePage
	}
	notes := strings.TrimSpace(payload.Body)
	if runes := []rune(notes); len(runes) > 600 {
		notes = string(runes[:600]) + "…"
	}
	return UpdateCheckResult{
		CurrentVersion: currentVersion,
		LatestVersion:  latest,
		HasUpdate:      compareSemver(latest, currentVersion) > 0,
		ReleaseURL:     releaseURL,
		ReleaseNotes:   notes,
	}, nil
}

func checkUpdateFromURL(ctx context.Context, apiURL, currentVersion string) (UpdateCheckResult, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, apiURL, nil)
	if err != nil {
		return UpdateCheckResult{}, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "bookdesk/"+currentVersion)

	resp, err := openAIHTTPClient.Do(req)
	if err != nil {
		return UpdateCheckResult{}, fmt.Errorf("无法连接到 GitHub Releases: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return UpdateCheckResult{}, fmt.Errorf("检查更新返回状态码 %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return UpdateCheckResult{}, err
	}
	return parseGitHubRelease(body, currentVersion)
}

// CheckUpdate 仅在用户主动点击设置里的「检查更新」时请求 GitHub Releases。
func (Library) CheckUpdate(ctx context.Context) (UpdateCheckResult, error) {
	return checkUpdateFromURL(ctx, defaultReleaseAPIURL, appVersion)
}
