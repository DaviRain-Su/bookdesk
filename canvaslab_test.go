package main

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func labFixture(id string) CanvasLabData {
	return CanvasLabData{BoardID: id, Version: 1, DocumentJSON: `{"format":"bookdesk.canvas-lab","version":1,"sourceBoardId":"` + id + `","document":{"store":{},"schema":{}},"session":null,"reading":{},"warnings":[]}`}
}

func TestCanvasLabRoundTripAndIsolation(t *testing.T) {
	setupImportTestDB(t)
	ctx := context.Background()
	b, err := (Board{}).Create(ctx, "原画布")
	if err != nil {
		t.Fatal(err)
	}
	value := labFixture(b.ID)
	if err := (Board{}).SaveLab(ctx, value); err != nil {
		t.Fatal(err)
	}
	got, err := (Board{}).LoadLab(ctx, b.ID)
	if err != nil || got == nil || got.DocumentJSON != value.DocumentJSON || got.UpdatedAt == 0 {
		t.Fatalf("roundtrip: %+v %v", got, err)
	}
	original, _ := getBoard(b.ID)
	if original.NodesJSON != b.NodesJSON || original.EdgesJSON != b.EdgesJSON {
		t.Fatal("source layout modified")
	}
	boards, _ := listBoards()
	if len(boards) != 1 {
		t.Fatal("lab leaked into board list")
	}
	if err := deleteBoard(b.ID); err != nil {
		t.Fatal(err)
	}
	if got, err := (Board{}).LoadLab(ctx, b.ID); err != nil || got != nil {
		t.Fatalf("lab not removed: %+v %v", got, err)
	}
	if err := (Board{}).SaveLab(ctx, value); !errors.Is(err, errCanvasLabSourceMissing) {
		t.Fatalf("deleted source recreated: %v", err)
	}
}

func TestCanvasLabRejectsInvalidWritesWithoutReplacingSavedDocument(t *testing.T) {
	setupImportTestDB(t)
	ctx := context.Background()
	b, _ := (Board{}).Create(ctx, "原画布")
	valid := labFixture(b.ID)
	if err := (Board{}).SaveLab(ctx, valid); err != nil {
		t.Fatal(err)
	}
	cases := []CanvasLabData{
		{BoardID: b.ID, Version: 2, DocumentJSON: valid.DocumentJSON},
		{BoardID: b.ID, Version: 1, DocumentJSON: "["},
		{BoardID: b.ID, Version: 1, DocumentJSON: "null"},
		{BoardID: b.ID, Version: 1, DocumentJSON: strings.Repeat(" ", maxCanvasLabBytes+1)},
		{BoardID: b.ID, Version: 1, DocumentJSON: strings.Replace(valid.DocumentJSON, `"version":1`, `"version":2`, 1)},
		{BoardID: b.ID, Version: 1, DocumentJSON: strings.ReplaceAll(valid.DocumentJSON, b.ID, "another")},
	}
	for _, value := range cases {
		if err := (Board{}).SaveLab(ctx, value); !errors.Is(err, errInvalidCanvasLab) {
			t.Fatalf("accepted invalid document: %v", err)
		}
		got, _ := (Board{}).LoadLab(ctx, b.ID)
		if got.DocumentJSON != valid.DocumentJSON {
			t.Fatal("invalid write replaced saved document")
		}
	}
	if err := (Board{}).SaveLab(ctx, labFixture("missing")); !errors.Is(err, errCanvasLabSourceMissing) {
		t.Fatalf("missing source: %v", err)
	}
}

func TestCanvasLabFutureStorageAndAtomicDelete(t *testing.T) {
	setupImportTestDB(t)
	ctx := context.Background()
	b, _ := (Board{}).Create(ctx, "原画布")
	valid := labFixture(b.ID)
	if err := (Board{}).SaveLab(ctx, valid); err != nil {
		t.Fatal(err)
	}
	d, _ := db()
	if _, err := d.Execute(ctx, "CREATE TRIGGER reject_board_delete BEFORE DELETE ON whiteboards BEGIN SELECT RAISE(ABORT, 'test'); END"); err != nil {
		t.Fatal(err)
	}
	if err := deleteBoard(b.ID); err == nil {
		t.Fatal("expected trigger failure")
	}
	if got, err := (Board{}).LoadLab(ctx, b.ID); err != nil || got == nil {
		t.Fatalf("partial delete: %+v %v", got, err)
	}
	if _, err := d.Execute(ctx, "UPDATE canvas_labs SET version = 2 WHERE board_id = ?", b.ID); err != nil {
		t.Fatal(err)
	}
	if err := (Board{}).SaveLab(ctx, valid); !errors.Is(err, errInvalidCanvasLab) {
		t.Fatalf("overwrote future storage: %v", err)
	}
	got, _ := (Board{}).LoadLab(ctx, b.ID)
	if got.Version != 2 || got.DocumentJSON != valid.DocumentJSON {
		t.Fatal("future document changed")
	}
	if _, err := d.Execute(ctx, "DROP TRIGGER reject_board_delete"); err != nil {
		t.Fatal(err)
	}
	if err := deleteBoard(b.ID); err != nil {
		t.Fatal(err)
	}
}

func TestCanvasLabMaximumDocumentSize(t *testing.T) {
	setupImportTestDB(t)
	ctx := context.Background()
	b, _ := (Board{}).Create(ctx, "原画布")
	value := labFixture(b.ID)
	prefix := strings.TrimSuffix(value.DocumentJSON, "}") + `,"padding":"`
	value.DocumentJSON = prefix + strings.Repeat("x", maxCanvasLabBytes-len(prefix)-2) + `"}`
	if len(value.DocumentJSON) != maxCanvasLabBytes {
		t.Fatal("invalid boundary fixture")
	}
	if err := (Board{}).SaveLab(ctx, value); err != nil {
		t.Fatal(err)
	}
	tooLarge := value
	tooLarge.DocumentJSON += " "
	if err := (Board{}).SaveLab(ctx, tooLarge); !errors.Is(err, errInvalidCanvasLab) {
		t.Fatalf("accepted over-limit document: %v", err)
	}
	got, _ := (Board{}).LoadLab(ctx, b.ID)
	if got.DocumentJSON != value.DocumentJSON {
		t.Fatal("over-limit write replaced document")
	}
}
