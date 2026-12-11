/**
 * 轻量手绘动态图解剧本（借鉴 Drawcast 极简子集）。
 * 逻辑画布固定为 960 x 540（16:9），所有坐标基于逻辑坐标系；
 * 渲染时按卡片容器实际像素与 DPR 等比缩放。
 */

export const DIAGRAM_WIDTH = 960;
export const DIAGRAM_HEIGHT = 540;
/** 底部字幕保留区：正文元素尽量留在 y <= 468 上方。 */
export const DIAGRAM_CAPTION_FLOOR = 468;

export type DiagramColor =
  | "ink"
  | "blue"
  | "teal"
  | "green"
  | "yellow"
  | "orange"
  | "red"
  | "violet"
  | "gray";

export interface PaletteColor {
  stroke: string;
  fill: string;
}

/** 与书桌浅色纸感一致的柔和调色板。 */
export const DIAGRAM_PALETTE: Record<DiagramColor, PaletteColor> = {
  ink: { stroke: "#2c2a26", fill: "#f4f1ea" },
  blue: { stroke: "#2b5f8c", fill: "#dcebf7" },
  teal: { stroke: "#1f6f68", fill: "#d5efe9" },
  green: { stroke: "#3a6b35", fill: "#dff0d8" },
  yellow: { stroke: "#9c6d14", fill: "#fbf0cc" },
  orange: { stroke: "#b5521d", fill: "#fbe2d0" },
  red: { stroke: "#a83232", fill: "#f9d6d5" },
  violet: { stroke: "#5c428a", fill: "#e8dff7" },
  gray: { stroke: "#6c685f", fill: "#eceae4" },
};

export type ElementType =
  | "rectangle"
  | "ellipse"
  | "diamond"
  | "text"
  | "arrow"
  | "line";

export type EnterStyle = "draw" | "fade" | "none";
export type StrokeStyle = "solid" | "dashed" | "dotted";
export type TextAlign = "left" | "center" | "right";
export type ArrowHead = "arrow" | "dot" | null;
export type Point = [number, number];

export interface BaseElementSpec {
  id: string;
  type: ElementType;
  color?: DiagramColor;
  strokeColor?: string;
  backgroundColor?: string;
  strokeWidth?: number;
  strokeStyle?: StrokeStyle;
  opacity?: number;
  roughness?: number;
  enter?: EnterStyle;
}

export interface ShapeElementSpec extends BaseElementSpec {
  type: "rectangle" | "ellipse" | "diamond";
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string;
  fontSize?: number;
  /** 该图解框所综合/对应的画布原卡 nodeId 列表，铺成卡片网时可自动回连原卡。 */
  refCardIds?: string[];
}

export interface TextElementSpec extends BaseElementSpec {
  type: "text";
  x: number;
  y: number;
  text: string;
  fontSize?: number;
  textAlign?: TextAlign;
}

export interface ArrowElementSpec extends BaseElementSpec {
  type: "arrow";
  from: string | Point;
  to: string | Point;
  via?: Point[];
  label?: string;
  fontSize?: number;
  startArrowhead?: ArrowHead;
  endArrowhead?: ArrowHead;
}

export interface LineElementSpec extends BaseElementSpec {
  type: "line";
  points: Point[];
  closed?: boolean;
}

export type DiagramElementSpec =
  | ShapeElementSpec
  | TextElementSpec
  | ArrowElementSpec
  | LineElementSpec;

export interface DiagramUpdateSpec {
  id: string | string[];
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  width?: number;
  height?: number;
  label?: string;
  text?: string;
  color?: DiagramColor;
  strokeColor?: string;
  backgroundColor?: string;
  strokeStyle?: StrokeStyle;
  opacity?: number;
}

export interface DiagramSendSpec {
  along: string | string[];
  color?: DiagramColor | string;
  reverse?: boolean;
}

export interface DiagramAction {
  at?: string | number;
  duration?: number;
  enter?: EnterStyle;
  add?: DiagramElementSpec | DiagramElementSpec[];
  update?: DiagramUpdateSpec | DiagramUpdateSpec[];
  remove?: string | string[];
  pulse?: string | string[];
  send?: string | string[] | DiagramSendSpec;
}

export interface DiagramStep {
  say?: string;
  do?: DiagramAction[];
  pause?: number;
}

export interface DiagramScript {
  diagram: 1;
  title?: string;
  structure?: "timeline" | "relations" | "flow" | "comparison" | "evolution";
  steps: DiagramStep[];
}

export interface DiagramCheckReport {
  errors: string[];
  warnings: string[];
}

export function resolveColors(spec: {
  color?: DiagramColor;
  strokeColor?: string;
  backgroundColor?: string;
  type?: ElementType;
}): { stroke: string; fill: string } {
  const palette = spec.color && spec.color in DIAGRAM_PALETTE
    ? DIAGRAM_PALETTE[spec.color]
    : undefined;
  const stroke = spec.strokeColor ?? palette?.stroke ?? DIAGRAM_PALETTE.ink.stroke;
  const isShape = spec.type === "rectangle" || spec.type === "ellipse" || spec.type === "diamond";
  const fill = spec.backgroundColor ?? (isShape ? (palette?.fill ?? "#faf8f3") : "transparent");
  return { stroke, fill };
}
