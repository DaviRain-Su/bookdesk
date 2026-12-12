import { describe, expect, test } from "bun:test";
import type { Node } from "@xyflow/react";
import { parseNodes, serializeNodes } from "../src/lib/board";
import {
  asSectionTone,
  computeWrapSectionBounds,
  findContainedNodeIds,
} from "../src/lib/sectionFrame";

const sizeOf = (node: Node) => ({
  width: Number((node.style as { width?: number } | undefined)?.width ?? 300),
  height: Number((node.style as { height?: number } | undefined)?.height ?? 200),
});

describe("sectionFrame", () => {
  test("findContainedNodeIds detects cards whose centers lie inside the frame and skips sections", () => {
    const section: Node = {
      id: "sec-1",
      type: "section",
      position: { x: 100, y: 100 },
      data: { title: "主题一", tone: "moss" },
      style: { width: 500, height: 400 },
      zIndex: -1,
    };
    const insideCard: Node = {
      id: "card-in",
      type: "text",
      position: { x: 150, y: 160 },
      data: {},
      style: { width: 200, height: 120 },
    };
    const outsideCard: Node = {
      id: "card-out",
      type: "text",
      position: { x: 700, y: 160 },
      data: {},
      style: { width: 200, height: 120 },
    };
    const otherSection: Node = {
      id: "sec-2",
      type: "section",
      position: { x: 120, y: 120 },
      data: {},
      style: { width: 300, height: 200 },
      zIndex: -1,
    };

    expect(
      findContainedNodeIds(section, [section, insideCard, outsideCard, otherSection], sizeOf),
    ).toEqual(["card-in"]);
  });

  test("computeWrapSectionBounds wraps selected cards with comfortable padding", () => {
    const c1: Node = {
      id: "c1",
      type: "text",
      position: { x: 200, y: 150 },
      data: {},
      style: { width: 300, height: 200 },
    };
    const c2: Node = {
      id: "c2",
      type: "text",
      position: { x: 540, y: 200 },
      data: {},
      style: { width: 300, height: 220 },
    };
    const bounds = computeWrapSectionBounds([c1, c2], sizeOf);
    expect(bounds).toEqual({
      x: 164,
      y: 92,
      width: 712,
      height: 364,
    });
    expect(computeWrapSectionBounds([], sizeOf)).toBeNull();
  });

  test("board serialization round-trips section width, height, and background zIndex", () => {
    const raw: Node[] = [
      {
        id: "sec-rt",
        type: "section",
        position: { x: 40.4, y: 80.6 },
        data: { title: "研究脉络", tone: "slate" },
        style: { width: 610, height: 420 },
        measured: { width: 640, height: 450 },
        zIndex: -1,
      },
    ];
    const saved = serializeNodes(raw);
    const loaded = parseNodes(saved);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.type).toBe("section");
    expect(loaded[0]?.zIndex).toBe(-1);
    expect(loaded[0]?.style).toEqual({ width: 640, height: 450 });
    expect(loaded[0]?.position).toEqual({ x: 40, y: 81 });
  });

  test("asSectionTone falls back to sand for unknown values", () => {
    expect(asSectionTone("moss")).toBe("moss");
    expect(asSectionTone("plum")).toBe("plum");
    expect(asSectionTone("unknown")).toBe("sand");
    expect(asSectionTone(null)).toBe("sand");
  });
});
