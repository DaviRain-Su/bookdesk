import { MarkerType, type Edge, type Node } from "@xyflow/react";
import {
  DIAGRAM_PALETTE,
  type DiagramColor,
  type DiagramElementSpec,
  type DiagramScript,
  type ElementType,
  type StrokeStyle,
} from "./types";

interface FinalElement {
  id: string;
  type: ElementType;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  text?: string;
  color?: DiagramColor;
  strokeStyle?: StrokeStyle;
  opacity: number;
  from?: string;
  to?: string;
  order: number;
  stepSay?: string;
  refCardIds?: string[];
}

export interface BoardRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiagramBoardPlan {
  nodes: Node[];
  edges: Edge[];
  bounds: BoardRect;
}

export interface DiagramToBoardOptions {
  /** 画布上已有节点的包围盒，用于自动避让空白区域。 */
  existingRects: BoardRect[];
  /** 画布上已有原卡节点 ID 到包围盒的映射，用于按 refCardIds 自动回连原卡。 */
  existingNodeRects?: Record<string, BoardRect>;
  /** 本次分析输入的原卡 ID 列表（兜底：若模型未写 refCardIds 但输入卡 <= 4 张，可连到第一张总结卡）。 */
  sourceCardIds?: string[];
  /** 首选锚点（例如来源书卡或图解卡右侧）。 */
  anchor: { x: number; y: number };
  bookId?: string | null;
  source?: string;
  quoteLocation?: {
    bookId: string;
    cfi: string | null;
    spineIndex: number;
    href: string | null;
    pageLabel: string | null;
    charOffset: number | null;
  } | null;
  /** 生成唯一 id 的工厂，测试可注入确定性序列。 */
  createId?: (prefix: string, index: number) => string;
}

/** 按两张卡片的中心相对位置选择最顺直的连接点，避免上下排列时连线绕大弯。 */
function pickEdgeHandles(
  from: { x: number; y: number; w: number; h: number },
  to: { x: number; y: number; w: number; h: number },
): { sourceHandle?: string; targetHandle?: string } {
  const dx = to.x + to.w / 2 - (from.x + from.w / 2);
  const dy = to.y + to.h / 2 - (from.y + from.h / 2);
  if (Math.abs(dy) > Math.abs(dx) * 1.15) {
    return dy >= 0
      ? { sourceHandle: "bottom", targetHandle: "top" }
      : { sourceHandle: "top-out", targetHandle: "bottom-in" };
  }
  return dx >= 0
    ? {}
    : { sourceHandle: "left-out", targetHandle: "right-in" };
}

const CARD_WIDTH = 228;
const CARD_HEIGHT = 128;
const SCALE_X = 1.26;
const SCALE_Y = 1.32;
const MIN_GAP_X = 36;
const MIN_GAP_Y = 32;

function splitHeadingAndBody(raw: string): { title: string; body: string } {
  const lines = raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return { title: "", body: "" };
  if (lines.length === 1) {
    const line = lines[0]!;
    if (line.length <= 18) return { title: line, body: "" };
    return { title: line.slice(0, 14) + "…", body: line };
  }
  return { title: lines[0]!, body: lines.slice(1).join("\n") };
}

function rectsOverlap(a: BoardRect, b: BoardRect, pad = 20): boolean {
  return (
    a.x < b.x + b.width + pad &&
    b.x < a.x + a.width + pad &&
    a.y < b.y + b.height + pad &&
    b.y < a.y + a.height + pad
  );
}

/** 模拟执行整段剧本，提取尾帧存活的形状、文本与连接两元素的箭头。 */
function extractFinalElements(script: DiagramScript): {
  cards: FinalElement[];
  arrows: FinalElement[];
} {
  const live = new Map<string, FinalElement>();
  let seq = 0;

  for (const step of script.steps) {
    const stepSay = (step.say ?? "").trim();
    const actions = Array.isArray(step.do) ? step.do : [];
    for (const action of actions) {
      if (action.add !== undefined) {
        const list: DiagramElementSpec[] = Array.isArray(action.add) ? action.add : [action.add];
        for (const el of list) {
          const base: FinalElement = {
            id: el.id,
            type: el.type,
            x: 0,
            y: 0,
            w: 180,
            h: 88,
            color: el.color,
            strokeStyle: el.strokeStyle,
            opacity: typeof el.opacity === "number" ? el.opacity : 100,
            order: seq++,
            stepSay,
          };
          if (el.type === "rectangle" || el.type === "ellipse" || el.type === "diamond") {
            const refCardIds = Array.isArray(el.refCardIds)
              ? el.refCardIds.filter((v): v is string => typeof v === "string" && v.trim() !== "")
              : undefined;
            live.set(el.id, {
              ...base,
              x: el.x,
              y: el.y,
              w: el.width,
              h: el.height,
              label: el.label,
              ...(refCardIds && refCardIds.length > 0 ? { refCardIds } : {}),
            });
          } else if (el.type === "text") {
            live.set(el.id, {
              ...base,
              x: el.x,
              y: el.y,
              w: 200,
              h: 64,
              text: el.text,
            });
          } else if (el.type === "arrow") {
            live.set(el.id, {
              ...base,
              from: typeof el.from === "string" ? el.from : undefined,
              to: typeof el.to === "string" ? el.to : undefined,
              label: el.label,
            });
          }
        }
      } else if (action.update !== undefined) {
        const list = Array.isArray(action.update) ? action.update : [action.update];
        for (const u of list) {
          const ids = Array.isArray(u.id) ? u.id : [u.id];
          for (const id of ids) {
            const cur = live.get(id);
            if (!cur) continue;
            if (typeof u.x === "number") cur.x = u.x;
            if (typeof u.y === "number") cur.y = u.y;
            if (typeof u.dx === "number") cur.x += u.dx;
            if (typeof u.dy === "number") cur.y += u.dy;
            if (typeof u.width === "number") cur.w = u.width;
            if (typeof u.height === "number") cur.h = u.height;
            if (typeof u.label === "string") cur.label = u.label;
            if (typeof u.text === "string") cur.text = u.text;
            if (u.color) cur.color = u.color;
            if (u.strokeStyle) cur.strokeStyle = u.strokeStyle;
            if (typeof u.opacity === "number") cur.opacity = u.opacity;
          }
        }
      } else if (action.remove !== undefined) {
        const ids = Array.isArray(action.remove) ? action.remove : [action.remove];
        for (const id of ids) live.delete(id);
      }
    }
  }

  const all = [...live.values()].sort((a, b) => a.order - b.order);
  const shapes = all.filter(
    (el) =>
      (el.type === "rectangle" || el.type === "ellipse" || el.type === "diamond") &&
      el.opacity > 10 &&
      Boolean((el.label ?? "").trim()),
  );
  // 只有当剧本里没有形状框、或独立文本有实质内容且不是单字坐标标签时，才把 text 转成卡片。
  const texts = all.filter(
    (el) =>
      el.type === "text" &&
      el.opacity > 10 &&
      (el.text ?? "").trim().length >= (shapes.length > 0 ? 5 : 1),
  );

  // 如果某个 text 紧贴在已有 shape 附近且很短，通常是图注，优先只保留 shapes；若剧本全是 text 则全部保留。
  const cards = shapes.length > 0
    ? [
        ...shapes,
        ...texts.filter((t) =>
          !shapes.some(
            (s) =>
              Math.abs(t.x - (s.x + s.w / 2)) < s.w * 0.75 &&
              Math.abs(t.y - (s.y + s.h / 2)) < s.h * 0.9,
          ),
        ),
      ]
    : texts;

  const cardIds = new Set(cards.map((c) => c.id));
  const arrows = all.filter(
    (el) =>
      el.type === "arrow" &&
      el.opacity > 10 &&
      el.from &&
      el.to &&
      cardIds.has(el.from) &&
      cardIds.has(el.to),
  );

  return { cards, arrows };
}

/** 对一组卡片做轻量松弛排布，避免拆到 React Flow 后卡片互相压住。 */
function separateCards(items: { x: number; y: number; w: number; h: number }[]) {
  for (let iter = 0; iter < 16; iter++) {
    let moved = false;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!;
        const b = items[j]!;
        const overlapX =
          Math.min(a.x + a.w + MIN_GAP_X, b.x + b.w + MIN_GAP_X) - Math.max(a.x, b.x);
        const overlapY =
          Math.min(a.y + a.h + MIN_GAP_Y, b.y + b.h + MIN_GAP_Y) - Math.max(a.y, b.y);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          if (overlapX <= overlapY) {
            const push = overlapX / 2 + 2;
            if (a.x <= b.x) {
              a.x -= push;
              b.x += push;
            } else {
              a.x += push;
              b.x -= push;
            }
          } else {
            const push = overlapY / 2 + 2;
            if (a.y <= b.y) {
              a.y -= push;
              b.y += push;
            } else {
              a.y += push;
              b.y -= push;
            }
          }
        }
      }
    }
    if (!moved) break;
  }
}

/** 把一个区域平移到画布上不压住已有卡片的空白区域。 */
function findClearOrigin(
  groupSize: { width: number; height: number },
  anchor: { x: number; y: number },
  existing: BoardRect[],
): { x: number; y: number } {
  const candidates: { x: number; y: number }[] = [
    { x: anchor.x, y: anchor.y },
    { x: anchor.x, y: anchor.y + 380 },
    { x: anchor.x + 420, y: anchor.y },
    { x: anchor.x, y: anchor.y - groupSize.height - 60 },
  ];

  for (const pos of candidates) {
    const rect: BoardRect = { x: pos.x, y: pos.y, ...groupSize };
    if (!existing.some((other) => rectsOverlap(rect, other, 28))) {
      return pos;
    }
  }

  // 退路：放到当前画布所有节点最右侧再留出间距
  const maxRight = existing.reduce((acc, r) => Math.max(acc, r.x + r.width), anchor.x);
  const minTop = existing.reduce((acc, r) => Math.min(acc, r.y), anchor.y);
  return { x: Math.round(maxRight + 80), y: Math.round(minTop) };
}

/**
 * 将手绘图解剧本转换为书桌上真实可编辑的 React Flow TextNode 卡片与带文字连线。
 */
export function diagramToBoardGraph(
  script: DiagramScript,
  options: DiagramToBoardOptions,
): DiagramBoardPlan {
  const { cards, arrows } = extractFinalElements(script);
  const nextId =
    options.createId ??
    ((prefix: string) => `${prefix}-${crypto.randomUUID()}`);

  if (cards.length === 0) {
    return {
      nodes: [],
      edges: [],
      bounds: { x: options.anchor.x, y: options.anchor.y, width: 0, height: 0 },
    };
  }

  // 先在局部坐标系里映射坐标并做防重叠松弛
  const minX = Math.min(...cards.map((c) => c.x));
  const minY = Math.min(...cards.map((c) => c.y));
  const placed = cards.map((card) => ({
    card,
    x: Math.round((card.x - minX) * SCALE_X),
    y: Math.round((card.y - minY) * SCALE_Y),
    w: CARD_WIDTH,
    h: CARD_HEIGHT,
  }));
  separateCards(placed);

  // 归一化局部左上角回 (0, 0)
  const normMinX = Math.min(...placed.map((p) => p.x));
  const normMinY = Math.min(...placed.map((p) => p.y));
  for (const item of placed) {
    item.x -= normMinX;
    item.y -= normMinY;
  }

  const groupWidth = Math.max(...placed.map((p) => p.x + p.w));
  const groupHeight = Math.max(...placed.map((p) => p.y + p.h));
  const origin = findClearOrigin(
    { width: groupWidth, height: groupHeight },
    options.anchor,
    options.existingRects,
  );

  const idMap = new Map<string, string>();
  const placedMap = new Map<string, { x: number; y: number; w: number; h: number }>();
  const nodes: Node[] = placed.map((item, idx) => {
    const nodeId = nextId("text", idx);
    idMap.set(item.card.id, nodeId);
    const pos = {
      x: Math.round(origin.x + item.x),
      y: Math.round(origin.y + item.y),
    };
    placedMap.set(nodeId, { x: pos.x, y: pos.y, w: item.w, h: item.h });
    const rawText = (item.card.label ?? item.card.text ?? "").trim();
    const { title, body } = splitHeadingAndBody(rawText);
    const accentColor =
      item.card.color && item.card.color in DIAGRAM_PALETTE
        ? DIAGRAM_PALETTE[item.card.color].stroke
        : undefined;
    const isDimmed = item.card.opacity < 60;

    return {
      id: nodeId,
      type: "text",
      position: pos,
      data: {
        title,
        body: body || (item.card.stepSay && cards.length <= 5 ? item.card.stepSay : ""),
        source: options.source || script.title || "",
        sourceBookId: options.bookId ?? null,
        ...(options.quoteLocation ? { quoteLocation: options.quoteLocation } : {}),
        kind: "ai",
        ...(isDimmed ? { tone: "muted" as const } : {}),
        ...(accentColor ? { accentColor } : {}),
      },
      style: { width: CARD_WIDTH },
    };
  });

  const edges: Edge[] = [];
  arrows.forEach((arrow, idx) => {
    const source = arrow.from ? idMap.get(arrow.from) : undefined;
    const target = arrow.to ? idMap.get(arrow.to) : undefined;
    if (!source || !target || source === target) return;
    const fromRect = placedMap.get(source);
    const toRect = placedMap.get(target);
    const handles = fromRect && toRect ? pickEdgeHandles(fromRect, toRect) : {};
    const stroke =
      arrow.color && arrow.color in DIAGRAM_PALETTE
        ? DIAGRAM_PALETTE[arrow.color].stroke
        : "#8f897d";
    const label = (arrow.label ?? "").trim();
    edges.push({
      id: nextId("e", idx),
      source,
      target,
      ...handles,
      type: "default",
      ...(label
        ? {
            label,
            labelStyle: { fill: "#4a463f", fontSize: 12, fontWeight: 500 },
            labelBgStyle: { fill: "#faf8f3", fillOpacity: 0.94 },
          }
        : {}),
      markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 16, height: 16 },
      style: {
        stroke,
        strokeWidth: 1.6,
        ...(arrow.strokeStyle === "dashed"
          ? { strokeDasharray: "6 4" }
          : arrow.strokeStyle === "dotted"
            ? { strokeDasharray: "2 4" }
            : {}),
      },
    });
  });

  // 自动回连画布上已有原卡：优先使用模型在元素上标注的 refCardIds；
  // 若模型未标注但本次分析明确带入了 1~4 张源卡片，则由源卡片虚线连到首张综合卡片，保持溯源。
  const existingNodeRects = options.existingNodeRects ?? {};
  const addedRefLinks = new Set<string>();
  let refEdgeSeq = edges.length;

  const pushRefEdge = (sourceCardId: string, targetNodeId: string) => {
    const srcRect = existingNodeRects[sourceCardId];
    const dstRect = placedMap.get(targetNodeId);
    if (!srcRect || !dstRect) return;
    const key = `${sourceCardId}->${targetNodeId}`;
    if (addedRefLinks.has(key)) return;
    addedRefLinks.add(key);
    const handles = pickEdgeHandles(
      { x: srcRect.x, y: srcRect.y, w: srcRect.width, h: srcRect.height },
      dstRect,
    );
    edges.push({
      id: nextId("e-ref", refEdgeSeq++),
      source: sourceCardId,
      target: targetNodeId,
      ...handles,
      type: "default",
      markerEnd: { type: MarkerType.ArrowClosed, color: "#b8b3a6", width: 14, height: 14 },
      style: { stroke: "#b8b3a6", strokeWidth: 1.35, strokeDasharray: "5 4" },
    });
  };

  for (const item of placed) {
    const targetNodeId = idMap.get(item.card.id);
    if (!targetNodeId || !item.card.refCardIds?.length) continue;
    for (const refId of item.card.refCardIds) {
      pushRefEdge(refId, targetNodeId);
    }
  }

  if (addedRefLinks.size === 0 && options.sourceCardIds && options.sourceCardIds.length > 0 && options.sourceCardIds.length <= 4) {
    const firstTarget = nodes[0]?.id;
    if (firstTarget) {
      for (const refId of options.sourceCardIds) {
        pushRefEdge(refId, firstTarget);
      }
    }
  }

  return {
    nodes,
    edges,
    bounds: {
      x: origin.x,
      y: origin.y,
      width: groupWidth,
      height: groupHeight,
    },
  };
}
