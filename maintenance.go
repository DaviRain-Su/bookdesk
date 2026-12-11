package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/egoist/mygo"
)

func isValidBackupName(name string) bool {
	return isSafeID(name) && strings.HasPrefix(name, "bookdesk-") && strings.HasSuffix(name, ".db")
}

// ListBackups 返回 data/backups/ 下所有数据库快照，按时间倒序排列（最新在前）。
func (Library) ListBackups(ctx context.Context) ([]BackupInfo, error) {
	return listBackups()
}

func listBackups() ([]BackupInfo, error) {
	backupDir := filepath.Join(userDataDir, "backups")
	entries, err := os.ReadDir(backupDir)
	if err != nil {
		if os.IsNotExist(err) {
			return []BackupInfo{}, nil
		}
		return nil, err
	}
	var out []BackupInfo
	for _, entry := range entries {
		if entry.IsDir() || !isValidBackupName(entry.Name()) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		out = append(out, BackupInfo{
			Name:    entry.Name(),
			Size:    info.Size(),
			ModTime: info.ModTime().Unix(),
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Name > out[j].Name
	})
	if out == nil {
		return []BackupInfo{}, nil
	}
	return out, nil
}

// BackupNow 立即触发一次 WAL 合拢与原子数据库快照。
func (Library) BackupNow(ctx context.Context) (BackupInfo, error) {
	d, err := db()
	if err != nil {
		return BackupInfo{}, err
	}
	return backupDatabaseWithInfo(d, ctx)
}

// ExportBackup 弹出系统保存对话框，把选定的快照流式复制到用户指定位置。
func (Library) ExportBackup(ctx context.Context, name string) (ShareFileResult, error) {
	if !isValidBackupName(name) {
		return ShareFileResult{}, fmt.Errorf("无效的备份文件名")
	}
	srcPath := filepath.Join(userDataDir, "backups", name)
	info, err := os.Stat(srcPath)
	if err != nil || info.IsDir() {
		return ShareFileResult{}, fmt.Errorf("找不到备份文件 %s", name)
	}
	path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent:      mygo.CallerWindow(ctx),
		Title:       "导出数据库备份",
		DefaultPath: defaultSavePath(name),
		ButtonLabel: "导出",
		Message:     "导出的 .db 文件包含全部书籍元信息、划线、笔记与画布布局。",
		Filters:     []mygo.FileFilter{{Name: "SQLite 数据库", Extensions: []string{"db"}}},
	})
	if err != nil {
		return ShareFileResult{}, err
	}
	if path == "" {
		return ShareFileResult{Cancelled: true}, nil
	}
	path, err = finalizeSavePath(path, "db")
	if err != nil {
		return ShareFileResult{}, err
	}
	if err := copyFile(srcPath, path); err != nil {
		return ShareFileResult{}, err
	}
	return ShareFileResult{Path: path}, nil
}

// CleanupOrphanImages 清理 images/ 中不再被任何画布节点、卡片、人物或书籍封面的文件。
func (Library) CleanupOrphanImages(ctx context.Context) (CleanupResult, error) {
	return cleanupOrphanImages()
}

func recordImageRef(refs map[string]bool, raw string) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return
	}
	if idx := strings.IndexAny(raw, "?#"); idx >= 0 {
		raw = raw[:idx]
	}
	raw = strings.ReplaceAll(raw, "\\", "/")
	const protoPrefix = "books://localhost/image/"
	switch {
	case strings.HasPrefix(raw, protoPrefix):
		name := filepath.Base(strings.TrimPrefix(raw, protoPrefix))
		if isSafeID(name) {
			refs[name] = true
		}
	case strings.HasPrefix(raw, "images/"):
		name := filepath.Base(strings.TrimPrefix(raw, "images/"))
		if isSafeID(name) {
			refs[name] = true
		}
	}
}

func cleanupOrphanImages() (CleanupResult, error) {
	d, err := db()
	if err != nil {
		return CleanupResult{}, err
	}
	ctx := context.Background()
	refs := map[string]bool{}

	boardRows, err := d.Query(ctx, "SELECT nodes_json FROM whiteboards")
	if err != nil {
		return CleanupResult{}, err
	}
	for _, row := range boardRows.Values {
		raw := strings.TrimSpace(asString(row[0]))
		if raw == "" {
			continue
		}
		var nodes []struct {
			Data map[string]any `json:"data"`
		}
		if err := json.Unmarshal([]byte(raw), &nodes); err != nil {
			return CleanupResult{}, fmt.Errorf("解析画布节点失败，已中止图片清理: %w", err)
		}
		for _, node := range nodes {
			if node.Data == nil {
				continue
			}
			if rel, ok := node.Data["imageRelPath"].(string); ok {
				recordImageRef(refs, rel)
			}
			if src, ok := node.Data["src"].(string); ok {
				recordImageRef(refs, src)
			}
		}
	}

	for _, query := range []string{
		"SELECT image_rel_path FROM cards WHERE image_rel_path IS NOT NULL",
		"SELECT image_rel_path FROM characters WHERE image_rel_path IS NOT NULL",
		"SELECT cover_rel_path FROM books WHERE cover_rel_path IS NOT NULL",
	} {
		rows, err := d.Query(ctx, query)
		if err != nil {
			return CleanupResult{}, err
		}
		for _, row := range rows.Values {
			if p := asOptString(row[0]); p != nil {
				recordImageRef(refs, *p)
			}
		}
	}

	entries, err := os.ReadDir(imagesDir)
	if err != nil {
		if os.IsNotExist(err) {
			return CleanupResult{}, nil
		}
		return CleanupResult{}, err
	}

	var result CleanupResult
	for _, entry := range entries {
		if entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		if refs[entry.Name()] {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		if err := os.Remove(filepath.Join(imagesDir, entry.Name())); err != nil {
			return result, err
		}
		result.Removed++
		result.FreedBytes += info.Size()
	}
	return result, nil
}
