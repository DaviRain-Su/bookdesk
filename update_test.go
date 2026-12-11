package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestAppVersionMatchesMygoJSON(t *testing.T) {
	raw, err := os.ReadFile("mygo.json")
	if err != nil {
		t.Fatalf("read mygo.json: %v", err)
	}
	var cfg struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatalf("parse mygo.json: %v", err)
	}
	if cfg.Version != appVersion {
		t.Fatalf("mygo.json version %q != appVersion %q", cfg.Version, appVersion)
	}
}

func TestCompareSemver(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"0.3.0", "0.3.0", 0},
		{"v0.3.0", "0.3.0", 0},
		{"0.3.1", "0.3.0", 1},
		{"0.4.0", "0.3.9", 1},
		{"1.0.0", "0.99.99", 1},
		{"0.2.9", "0.3.0", -1},
		{"0.3.0-beta.1", "0.3.0", -1},
		{"0.3.0", "0.3.0-beta.1", 1},
	}
	for _, tc := range cases {
		if got := compareSemver(tc.a, tc.b); got != tc.want {
			t.Errorf("compareSemver(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}
}

func TestParseGitHubRelease(t *testing.T) {
	newer := []byte(`{"tag_name":"v0.4.0","html_url":"https://github.com/DaviRain-Su/bookdesk/releases/tag/v0.4.0","body":"新功能"}`)
	res, err := parseGitHubRelease(newer, "0.3.0")
	if err != nil {
		t.Fatalf("parse newer: %v", err)
	}
	if !res.HasUpdate || res.LatestVersion != "0.4.0" || res.CurrentVersion != "0.3.0" {
		t.Fatalf("unexpected result for newer release: %+v", res)
	}

	same := []byte(`{"tag_name":"v0.3.0","html_url":"https://example.com","body":""}`)
	res, err = parseGitHubRelease(same, "0.3.0")
	if err != nil || res.HasUpdate {
		t.Fatalf("same version should not flag update: %+v, err=%v", res, err)
	}

	if _, err := parseGitHubRelease([]byte(`{"tag_name":""}`), "0.3.0"); err == nil {
		t.Fatalf("expected error on empty tag_name")
	}

	longBody := `{"tag_name":"v0.4.0","body":"` + strings.Repeat("字", 700) + `"}`
	res, err = parseGitHubRelease([]byte(longBody), "0.3.0")
	if err != nil {
		t.Fatalf("parse long body: %v", err)
	}
	if len([]rune(res.ReleaseNotes)) > 602 {
		t.Fatalf("release notes not truncated: len=%d", len([]rune(res.ReleaseNotes)))
	}
}
