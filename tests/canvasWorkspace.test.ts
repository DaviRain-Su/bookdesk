import { expect, test } from "bun:test";
import { labConversationKey, workspaceLayout } from "../src/lib/canvasWorkspace";

test("compact and regular workspaces reserve usable canvas and reading widths", () => {
  const small = workspaceLayout(960, true, true);
  expect(small.panelWidth).toBe(400);
  expect(small.sidebarWidth).toBe(0);
  expect(small.canvasWidth).toBe(560);
  expect(small.compactTools).toBe(true);
  const medium = workspaceLayout(1280, true, true);
  expect(medium.panelWidth).toBe(440);
  expect(medium.canvasWidth).toBe(840);
  const large = workspaceLayout(1440, true, true);
  expect(large.sidebarWidth).toBe(252);
  expect(large.panelWidth).toBe(460);
  expect(large.canvasWidth).toBe(728);
  expect(workspaceLayout(960, false, false).canvasWidth).toBe(960);
});

test("panel dragging clamps both limits and invalid dimensions remain finite", () => {
  expect(workspaceLayout(960, false, true, 900).panelWidth).toBe(560);
  expect(workspaceLayout(1440, false, true, 200).panelWidth).toBe(320);
  expect(workspaceLayout(1440, false, true, 1000).panelWidth).toBe(620);
  for (const width of [0, -1, NaN, Infinity]) {
    const layout = workspaceLayout(width, true, true, NaN);
    expect(Number.isFinite(layout.panelWidth)).toBe(true);
    expect(layout.canvasWidth).toBeGreaterThanOrEqual(400);
  }
});

test("copy conversations separate identical names, boards and book contexts", () => {
  const first = labConversationKey("board-a", "shape:one", "book");
  expect(first).toBe("lab:board-a:shape:one:book");
  expect(labConversationKey("board-a", "shape:two", "book")).not.toBe(first);
  expect(labConversationKey("board-b", "shape:one", "book")).not.toBe(first);
  expect(labConversationKey("board-a", "shape:one", "other")).not.toBe(first);
});
