import { describe, expect, test } from "bun:test";
import { createBoardHistory, type BoardSnapshot } from "../src/lib/boardHistory";

const snap = (n: string, e = "[]"): BoardSnapshot => ({ nodesJson: n, edgesJson: e });

describe("boardHistory", () => {
  test("records deduplicated edits and supports undo/redo sequence", () => {
    const h = createBoardHistory(snap("n0"));
    expect(h.canUndo()).toBe(false);
    expect(h.canRedo()).toBe(false);

    expect(h.record(snap("n0"))).toBe(false);
    expect(h.record(snap("n1"))).toBe(true);
    expect(h.record(snap("n2"))).toBe(true);
    expect(h.canUndo()).toBe(true);
    expect(h.canRedo()).toBe(false);

    expect(h.undo()).toEqual(snap("n1"));
    expect(h.canUndo()).toBe(true);
    expect(h.canRedo()).toBe(true);

    expect(h.undo()).toEqual(snap("n0"));
    expect(h.canUndo()).toBe(false);
    expect(h.undo()).toBeNull();

    expect(h.redo()).toEqual(snap("n1"));
    expect(h.redo()).toEqual(snap("n2"));
    expect(h.canRedo()).toBe(false);
    expect(h.redo()).toBeNull();
  });

  test("clears redo stack when a new edit occurs after undo", () => {
    const h = createBoardHistory(snap("a"));
    h.record(snap("b"));
    h.record(snap("c"));
    expect(h.undo()).toEqual(snap("b"));
    expect(h.canRedo()).toBe(true);

    h.record(snap("d"));
    expect(h.canRedo()).toBe(false);
    expect(h.redo()).toBeNull();
    expect(h.undo()).toEqual(snap("b"));
  });

  test("caps past stack at configured limit", () => {
    const h = createBoardHistory(snap("0"), 3);
    h.record(snap("1"));
    h.record(snap("2"));
    h.record(snap("3"));
    h.record(snap("4"));

    expect(h.undo()).toEqual(snap("3"));
    expect(h.undo()).toEqual(snap("2"));
    expect(h.undo()).toEqual(snap("1"));
    expect(h.undo()).toBeNull();
  });
});
