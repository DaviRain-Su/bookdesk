package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
)

const maxCanvasLabBytes = 8 << 20
const canvasLabVersion = 1

var errInvalidCanvasLab = errors.New("InvalidCanvasLab")
var errCanvasLabSourceMissing = errors.New("CanvasLabSourceMissing")

// CanvasLabData 是与原画布分开保存的实验副本，不进入普通画布列表。
type CanvasLabData struct {
	BoardID      string `json:"boardId"`
	Version      int64  `json:"version"`
	DocumentJSON string `json:"documentJson"`
	UpdatedAt    int64  `json:"updatedAt"`
}

func (Board) LoadLab(ctx context.Context, id string) (*CanvasLabData, error) {
	d, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := d.Query(ctx, "SELECT board_id, version, document_json, updated_at FROM canvas_labs WHERE board_id = ?", id)
	if err != nil {
		return nil, err
	}
	if len(rows.Values) == 0 {
		return nil, nil
	}
	row := rows.Values[0]
	return &CanvasLabData{BoardID: asString(row[0]), Version: asInt(row[1]), DocumentJSON: asString(row[2]), UpdatedAt: asInt(row[3])}, nil
}

func (Board) SaveLab(ctx context.Context, value CanvasLabData) error {
	if strings.TrimSpace(value.BoardID) == "" || value.Version != canvasLabVersion || len(value.DocumentJSON) > maxCanvasLabBytes {
		return errInvalidCanvasLab
	}
	var envelope struct {
		Format        string `json:"format"`
		Version       int    `json:"version"`
		SourceBoardID string `json:"sourceBoardId"`
		Document      struct {
			Store  map[string]json.RawMessage `json:"store"`
			Schema map[string]json.RawMessage `json:"schema"`
		} `json:"document"`
	}
	if err := json.Unmarshal([]byte(value.DocumentJSON), &envelope); err != nil ||
		envelope.Format != "bookdesk.canvas-lab" || envelope.Version != canvasLabVersion ||
		envelope.SourceBoardID != value.BoardID || envelope.Document.Store == nil || envelope.Document.Schema == nil {
		return errInvalidCanvasLab
	}
	d, err := db()
	if err != nil {
		return err
	}
	result, err := d.Execute(ctx, `INSERT INTO canvas_labs (board_id, version, document_json, updated_at)
SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM whiteboards WHERE id = ?)
ON CONFLICT(board_id) DO UPDATE SET document_json = excluded.document_json, updated_at = excluded.updated_at
WHERE canvas_labs.version = 1`,
		value.BoardID, value.Version, value.DocumentJSON, nowSeconds(), value.BoardID)
	if err != nil {
		return err
	}
	if result.Changes == 0 {
		source, err := getBoard(value.BoardID)
		if err != nil {
			return err
		}
		if source == nil {
			return errCanvasLabSourceMissing
		}
		return errInvalidCanvasLab
	}
	return nil
}
