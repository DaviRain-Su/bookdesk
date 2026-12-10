export interface HighlightColorDef {
  id: string;
  label: string;
  /** 浅色主题的填充色，和书页纸色相乘后仍然清楚。 */
  fill: string;
  /** 夜间主题的填充色：深色底上可见的暗色调，不吞掉浅色文字。 */
  nightFill: string;
}

const DEFAULT_COLOR: HighlightColorDef = {
  id: "yellow",
  label: "黄色",
  fill: "#ffe9a3",
  nightFill: "#b9922e",
};

/** 五色划线：颜色只影响显示，存进已有的 highlights.color 字段。 */
export const HIGHLIGHT_COLORS: HighlightColorDef[] = [
  DEFAULT_COLOR,
  { id: "green", label: "绿色", fill: "#bfe3c0", nightFill: "#3f7d50" },
  { id: "blue", label: "蓝色", fill: "#b9d8f2", nightFill: "#3f6f9e" },
  { id: "pink", label: "粉色", fill: "#f6c6d4", nightFill: "#a8556e" },
  { id: "purple", label: "紫色", fill: "#d9c9f0", nightFill: "#6f5a9e" },
];

export function highlightFill(color: string, dark = false): string {
  const def = HIGHLIGHT_COLORS.find((item) => item.id === color) ?? DEFAULT_COLOR;
  return dark ? def.nightFill : def.fill;
}

export function highlightLabel(color: string): string {
  return HIGHLIGHT_COLORS.find((item) => item.id === color)?.label ?? DEFAULT_COLOR.label;
}

/**
 * 划线高亮画在书页上方的 SVG 覆盖层里，两种主题用不同的画法：
 * - 浅色：靠 multiply 把填充色压进纸色，文字保持原色。WKWebView 里 SVG
 *   和 iframe 分层合成、blend 可能失效，退化为普通透明叠加，所以透明度
 *   压到 0.3，保证失效时深色文字也不会被明显冲淡。
 * - 夜间：multiply 会让填充色和黑底相乘直接消失，改用暗色调填充、
 *   普通叠加；浅色文字被压暗一点但仍和背景拉开对比。
 */
export function highlightPaintStyles(color: string, dark: boolean) {
  return dark
    ? { fill: highlightFill(color, true), "fill-opacity": "0.55" }
    : { fill: highlightFill(color, false), "fill-opacity": "0.3", "mix-blend-mode": "multiply" };
}

/**
 * 带评论的划线在原有填充外加一圈铅笔虚线，作为「这条划线有自己的想法」
 * 的角标；颜色随主题换深浅，其余划线不受影响。
 */
export function highlightEdgeStyles(dark: boolean) {
  return dark
    ? { stroke: "#c9a44a", "stroke-width": "1.2", "stroke-dasharray": "3 2", "stroke-opacity": "0.95" }
    : { stroke: "#8a6a14", "stroke-width": "1.2", "stroke-dasharray": "3 2", "stroke-opacity": "0.9" };
}

/** 书内搜索命中高亮：夜间同样要换成暗色调，否则看不见。 */
export function searchHighlightPaintStyles(dark: boolean) {
  return dark
    ? { fill: "#3f6f9e", "fill-opacity": "0.7" }
    : { fill: "#8fc1e3", "fill-opacity": "0.4", "mix-blend-mode": "multiply" };
}
