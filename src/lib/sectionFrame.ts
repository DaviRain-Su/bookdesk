import type { Node } from "@xyflow/react";

export type SectionToneId = "sand" | "moss" | "slate" | "amber" | "plum";

export interface SectionTone {
  id: SectionToneId;
  label: string;
  swatch: string;
}

export const SECTION_TONES: readonly SectionTone[] = [
  { id: "sand", label: "暖沙", swatch: "#d8d1c2" },
  { id: "moss", label: "苔绿", swatch: "#9ac2ab" },
  { id: "slate", label: "雾蓝", swatch: "#a3bdd6" },
  { id: "amber", label: "琥珀", swatch: "#e0be8a" },
  { id: "plum", label: "烟紫", swatch: "#c3b2d9" },
];

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const DEFAULT_SECTION_WIDTH = 520;
export const DEFAULT_SECTION_HEIGHT = 380;

export function asSectionTone(value: unknown): SectionToneId {
  switch (value) {
    case "moss":
    case "slate":
    case "amber":
    case "plum":
    case "sand":
      return value;
    default:
      return "sand";
  }
}

export function sectionBounds(node: Node): Rect {
  const style = node.style as { width?: number; height?: number } | undefined;
  const width = Number(
    node.measured?.width ?? node.width ?? style?.width ?? DEFAULT_SECTION_WIDTH,
  );
  const height = Number(
    node.measured?.height ?? node.height ?? style?.height ?? DEFAULT_SECTION_HEIGHT,
  );
  return {
    x: node.position.x,
    y: node.position.y,
    width: Number.isFinite(width) && width > 0 ? width : DEFAULT_SECTION_WIDTH,
    height: Number.isFinite(height) && height > 0 ? height : DEFAULT_SECTION_HEIGHT,
  };
}

/** 找出中心点落在分组框内部的非分组节点 ID，用于拖动分组框时联动移动内部卡片。 */
export function findContainedNodeIds(
  sectionNode: Node,
  allNodes: Node[],
  sizeOf: (node: Node) => { width: number; height: number },
): string[] {
  const frame = sectionBounds(sectionNode);
  const right = frame.x + frame.width;
  const bottom = frame.y + frame.height;
  const ids: string[] = [];
  for (const node of allNodes) {
    if (node.id === sectionNode.id || node.type === "section") continue;
    const size = sizeOf(node);
    const w = Number(node.measured?.width ?? node.width ?? size.width);
    const h = Number(node.measured?.height ?? node.height ?? size.height);
    const cx = node.position.x + w / 2;
    const cy = node.position.y + h / 2;
    if (cx >= frame.x && cx <= right && cy >= frame.y && cy <= bottom) {
      ids.push(node.id);
    }
  }
  return ids;
}

/** 为一组已选卡片计算带留白的分组框矩形；若没有选中非分组卡片则返回 null。 */
export function computeWrapSectionBounds(
  selectedNodes: Node[],
  sizeOf: (node: Node) => { width: number; height: number },
): Rect | null {
  const targets = selectedNodes.filter((n) => n.type !== "section");
  if (targets.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of targets) {
    const size = sizeOf(node);
    const w = Number(node.measured?.width ?? node.width ?? size.width);
    const h = Number(node.measured?.height ?? node.height ?? size.height);
    minX = Math.min(minX, node.position.x);
    minY = Math.min(minY, node.position.y);
    maxX = Math.max(maxX, node.position.x + w);
    maxY = Math.max(maxY, node.position.y + h);
  }
  const padX = 36;
  const padTop = 58;
  const padBottom = 36;
  return {
    x: Math.round(minX - padX),
    y: Math.round(minY - padTop),
    width: Math.max(360, Math.round(maxX - minX + padX * 2)),
    height: Math.max(240, Math.round(maxY - minY + padTop + padBottom)),
  };
}
