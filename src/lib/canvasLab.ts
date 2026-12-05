import type { Edge, Node, Viewport } from "@xyflow/react";

export const CANVAS_LAB_FORMAT = "bookdesk.canvas-lab";
export const CANVAS_LAB_VERSION = 1;
export const CANVAS_LAB_MAX_BYTES = 8 * 1024 * 1024;
export const CANVAS_LAB_SAVE_DELAY = 500;
export const CARD_DIMENSIONS = {
  book: { w: 640, h: 640 },
  text: { w: 320, h: 240 },
  image: { w: 320, h: 260 },
  character: { w: 260, h: 210 },
} as const;

export interface LegacyCanvasSnapshot { nodes: Node[]; edges: Edge[]; viewport: Viewport }
export type LabCardType = "bookdesk-book" | "bookdesk-note" | "bookdesk-image" | "bookdesk-character";
export interface PreparedCard {
  id: string; legacyId: string; type: LabCardType;
  x: number; y: number; w: number; h: number; dataJson: string;
}
export interface LabReading { cfi: string; spineIndex: number; percent: number; chapter: string }
export interface LabEnvelope {
  format: typeof CANVAS_LAB_FORMAT;
  version: typeof CANVAS_LAB_VERSION;
  sourceBoardId: string;
  document: Record<string, unknown>;
  session: Record<string, unknown> | null;
  reading: Record<string, LabReading>;
  warnings: string[];
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const fail = (): never => { throw new Error("实验画布格式不受支持或已损坏，原数据未修改。"); };

export function prepareLegacyCanvas(snapshot: LegacyCanvasSnapshot) {
  const { x, y, zoom } = snapshot.viewport;
  if (![x, y, zoom].every(Number.isFinite) || zoom <= 0) fail();
  const seen = new Set<string>();
  const kinds: Record<string, LabCardType> = {
    book: "bookdesk-book", text: "bookdesk-note", image: "bookdesk-image", character: "bookdesk-character",
  };
  const cards = snapshot.nodes.map((node): PreparedCard => {
    const kind = node.type ?? "text";
    if (!Object.hasOwn(kinds, kind) || !node.id || seen.has(node.id)) fail();
    seen.add(node.id);
    const defaults = CARD_DIMENSIONS[kind as keyof typeof CARD_DIMENSIONS];
    const w = Number(node.style?.width ?? defaults.w);
    const h = Number(node.style?.height ?? defaults.h);
    if (![node.position.x, node.position.y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) fail();
    const data = { ...node.data };
    delete data.reveal;
    return { id: `shape:bookdesk:${node.id}`, legacyId: node.id, type: kinds[kind]!,
      x: node.position.x, y: node.position.y, w, h, dataJson: JSON.stringify(data) };
  });
  const byId = new Map(cards.map((card) => [card.legacyId, card]));
  const warnings: string[] = [];
  const edgeIds = new Set<string>();
  const connections = snapshot.edges.flatMap((edge) => {
    if (!edge.id || edgeIds.has(edge.id)) fail();
    edgeIds.add(edge.id);
    const from = byId.get(edge.source), to = byId.get(edge.target);
    if (!from || !to) { warnings.push(`连线 ${edge.id} 缺少卡片，未导入。`); return []; }
    return [{ id: `shape:bookdesk-edge:${edge.id}`, fromId: from.id, toId: to.id }];
  });
  return { cards, connections, warnings, camera: { x: x / zoom, y: y / zoom, z: zoom } };
}

export function makeLabEnvelope(
  sourceBoardId: string, document: Record<string, unknown>, session: Record<string, unknown> | null,
  reading: Record<string, LabReading>, warnings: string[],
): LabEnvelope {
  const value = { format: CANVAS_LAB_FORMAT, version: CANVAS_LAB_VERSION, sourceBoardId, document, session, reading, warnings };
  return parseLabEnvelope(JSON.stringify(value), sourceBoardId);
}

export function parseLabEnvelope(json: string, boardId: string): LabEnvelope {
  if (new TextEncoder().encode(json).byteLength > CANVAS_LAB_MAX_BYTES) fail();
  let value: unknown;
  try { value = JSON.parse(json); } catch { return fail(); }
  if (!object(value) || value.format !== CANVAS_LAB_FORMAT || value.version !== CANVAS_LAB_VERSION ||
      !boardId || value.sourceBoardId !== boardId || !object(value.document) ||
      !object(value.document.store) || !object(value.document.schema) ||
      !(value.session === null || object(value.session)) || !object(value.reading) ||
      !Array.isArray(value.warnings) || !value.warnings.every((w) => typeof w === "string")) return fail();
  for (const [bookId, progress] of Object.entries(value.reading)) {
    if (!bookId || !object(progress) || typeof progress.cfi !== "string" || !progress.cfi ||
      typeof progress.spineIndex !== "number" || !Number.isInteger(progress.spineIndex) || progress.spineIndex < 0 ||
      typeof progress.percent !== "number" || !Number.isFinite(progress.percent) || progress.percent < 0 || progress.percent > 1 ||
      typeof progress.chapter !== "string") fail();
  }
  return value as unknown as LabEnvelope;
}
