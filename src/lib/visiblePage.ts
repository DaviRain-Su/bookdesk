import type { Contents } from "epubjs";

export interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ClientWindow {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * 把宿主的可视区域换算成 iframe 自己的坐标。
 * epub.js 分页时 iframe 往往和整章一样宽，不能用 iframe 的 innerWidth 当一页。
 */
export function frameVisibleWindow(host: RectBox, frame: RectBox): ClientWindow {
  const left = host.left - frame.left;
  const top = host.top - frame.top;
  return {
    left,
    top,
    right: left + Math.max(0, host.width),
    bottom: top + Math.max(0, host.height),
  };
}

function cleanPageText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** 探针必须落在页内。贴着右缘或下缘会读到下一页的最后一行。 */
export function visibleProbePoint(
  view: ClientWindow,
  edge: "start" | "end",
  vertical: boolean,
): { x: number; y: number } {
  const inset = 1;
  switch (edge) {
    case "start":
      return vertical
        ? { x: view.right - inset, y: view.top + inset }
        : { x: view.left + inset, y: view.top + inset };
    case "end":
      return vertical
        ? { x: view.left + inset, y: view.bottom - inset }
        : { x: view.right - inset, y: view.bottom - inset };
    default: {
      const unreachable: never = edge;
      return unreachable;
    }
  }
}

/** 沿页尾内侧多取几个点，页底的注音行不会只被角落那一个点漏掉。点都在页内。 */
export function pageEdgeProbePoints(view: ClientWindow, vertical: boolean): { x: number; y: number }[] {
  const start = visibleProbePoint(view, "start", vertical);
  const end = visibleProbePoint(view, "end", vertical);
  const points = [end];
  for (const t of [0.25, 0.5, 0.75]) {
    if (vertical) {
      points.push({ x: end.x, y: start.y + (end.y - start.y) * t });
    } else {
      points.push({ x: start.x + (end.x - start.x) * t, y: end.y });
    }
  }
  return points;
}

const rangeEndToEnd = 2;

/** 两个探针里保留文档顺序更靠后的那个。 */
export function preferLaterEnd<T extends { compareBoundaryPoints(how: number, source: T): number }>(
  best: T | null,
  hit: T,
): T {
  if (!best || hit.compareBoundaryPoints(rangeEndToEnd, best) > 0) return hit;
  return best;
}

function furthestCaret(
  doc: Document,
  points: { x: number; y: number }[],
  fallback: { x: number; y: number },
): Range | null {
  let best = doc.caretRangeFromPoint(fallback.x, fallback.y);
  for (const point of points) {
    const hit = doc.caretRangeFromPoint(point.x, point.y);
    if (!hit) continue;
    best = preferLaterEnd(best, hit);
  }
  return best;
}

/** 只取落在 view 里的文字。view 是文档坐标，不是 iframe 的整章尺寸。 */
export function textInClientWindow(doc: Document, view: ClientWindow): string {
  const width = view.right - view.left;
  const height = view.bottom - view.top;
  if (width < 8 || height < 8) return "";
  try {
    const writingMode = doc.defaultView?.getComputedStyle(doc.documentElement).writingMode || "";
    const vertical = writingMode.startsWith("vertical");
    const startPoint = visibleProbePoint(view, "start", vertical);
    const endPoint = visibleProbePoint(view, "end", vertical);
    const start = doc.caretRangeFromPoint(startPoint.x, startPoint.y);
    const end = furthestCaret(doc, pageEdgeProbePoints(view, vertical), endPoint);
    if (start && end) {
      const range = doc.createRange();
      const ordered = start.compareBoundaryPoints(Range.START_TO_START, end) <= 0;
      const from = ordered ? start : end;
      const to = ordered ? end : start;
      range.setStart(from.startContainer, from.startOffset);
      range.setEnd(to.endContainer, to.endOffset);
      const text = cleanPageText(range.toString());
      if (text) return text;
    }
  } catch {
    /* 个别书页没有 caretRangeFromPoint，改用矩形 */
  }
  if (!doc.body) return "";
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  const probe = doc.createRange();
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const value = node.data.trim();
    if (!value) continue;
    probe.selectNodeContents(node);
    const rect = probe.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const overlaps =
      rect.right > view.left &&
      rect.left < view.right &&
      rect.bottom > view.top &&
      rect.top < view.bottom;
    if (overlaps) parts.push(value);
  }
  return cleanPageText(parts.join(" "));
}

export function textBetweenCfis(
  doc: Document,
  rangeAt: (cfi: string) => Range | null,
  startCfi: string,
  endCfi: string,
): string {
  try {
    const start = rangeAt(startCfi);
    const end = rangeAt(endCfi);
    if (!start || !end) return "";
    const range = doc.createRange();
    const ordered = start.compareBoundaryPoints(Range.START_TO_START, end) <= 0;
    const from = ordered ? start : end;
    const to = ordered ? end : start;
    range.setStart(from.startContainer, from.startOffset);
    range.setEnd(to.endContainer, to.endOffset);
    return cleanPageText(range.toString());
  } catch {
    return "";
  }
}

interface LocatedPage {
  start?: { cfi?: string };
  end?: { cfi?: string };
}

/**
 * 几何裁剪是一页的边界。裁出来是空的就返回空，
 * 不要退回 epub.js 的页尾 CFI，那一刀常常把下一段整段算进来。
 */
export function chooseVisibleText(_cfiText: string, geoText: string): string {
  return geoText;
}

function geometryText(contents: Contents[], host: HTMLElement): string {
  const hostRect = host.getBoundingClientRect();
  const parts: string[] = [];
  for (const item of contents) {
    const frame = item.document.defaultView?.frameElement as HTMLElement | null;
    if (!frame) continue;
    const text = textInClientWindow(
      item.document,
      frameVisibleWindow(hostRect, frame.getBoundingClientRect()),
    );
    if (text) parts.push(text);
  }
  return parts.join("\n");
}

function cfiText(location: unknown, contents: Contents[]): string {
  const located = location as LocatedPage | null | undefined;
  const startCfi = located?.start?.cfi ?? "";
  const endCfi = located?.end?.cfi ?? "";
  if (!startCfi || !endCfi || startCfi === endCfi) return "";
  const parts: string[] = [];
  for (const item of contents) {
    const text = textBetweenCfis(
      item.document,
      (cfi) => {
        try {
          return item.range(cfi);
        } catch {
          return null;
        }
      },
      startCfi,
      endCfi,
    );
    if (text) parts.push(text);
  }
  return parts.join("\n");
}

/** 当前页文字。几何可见区域优先，避免跨页段落被 CFI 整段算进来。 */
export function visibleTextFromReader(
  location: unknown,
  contents: Contents[],
  host: HTMLElement,
): string {
  return chooseVisibleText(cfiText(location, contents), geometryText(contents, host));
}
