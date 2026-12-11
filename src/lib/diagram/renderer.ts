import rough from "roughjs";
import {
  DIAGRAM_HEIGHT,
  DIAGRAM_PALETTE,
  DIAGRAM_WIDTH,
  resolveColors,
  type DiagramColor,
  type DiagramElementSpec,
  type DiagramScript,
  type ElementType,
  type Point,
  type StrokeStyle,
  type TextAlign,
} from "./types";
import { resolveArrowPolyline } from "./check";
import { activeCaptionAt, type CompiledTimeline } from "./timeline";
import { measureTextEm } from "./text";

const roughCanvasCache = new WeakMap<HTMLCanvasElement, ReturnType<typeof rough.canvas>>();
const dotPatternCache = new WeakMap<CanvasRenderingContext2D, CanvasPattern | null>();
let dotTileCanvas: HTMLCanvasElement | null = null;

function getRoughCanvas(canvas: HTMLCanvasElement) {
  let rc = roughCanvasCache.get(canvas);
  if (!rc) {
    rc = rough.canvas(canvas);
    roughCanvasCache.set(canvas, rc);
  }
  return rc;
}

function fillDotGrid(ctx: CanvasRenderingContext2D) {
  let pattern = dotPatternCache.get(ctx);
  if (pattern === undefined) {
    pattern = null;
    if (typeof document !== "undefined" && typeof ctx.createPattern === "function") {
      if (!dotTileCanvas) {
        dotTileCanvas = document.createElement("canvas");
        dotTileCanvas.width = 32;
        dotTileCanvas.height = 32;
        const tileCtx = dotTileCanvas.getContext("2d");
        if (tileCtx) {
          tileCtx.fillStyle = "rgba(130, 122, 108, 0.14)";
          tileCtx.fillRect(24, 24, 1.4, 1.4);
        }
      }
      pattern = ctx.createPattern(dotTileCanvas, "repeat");
    }
    dotPatternCache.set(ctx, pattern);
  }
  if (pattern) {
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, DIAGRAM_WIDTH, DIAGRAM_HEIGHT);
    return;
  }
  ctx.fillStyle = "rgba(130, 122, 108, 0.14)";
  for (let gx = 24; gx < DIAGRAM_WIDTH; gx += 32) {
    for (let gy = 24; gy < DIAGRAM_HEIGHT; gy += 32) {
      ctx.fillRect(gx, gy, 1.4, 1.4);
    }
  }
}

interface RenderState {
  id: string;
  type: ElementType;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  text?: string;
  fontSize: number;
  textAlign: TextAlign;
  stroke: string;
  fill: string;
  strokeWidth: number;
  strokeStyle: StrokeStyle;
  roughness: number;
  opacity: number;
  reveal: number;
  pulseScale: number;
  from?: string | Point;
  to?: string | Point;
  via?: Point[];
  startArrowhead?: "arrow" | "dot" | null;
  endArrowhead?: "arrow" | "dot" | null;
  points?: Point[];
  closed?: boolean;
  seed: number;
}

interface SignalDot {
  along: string;
  progress: number;
  color: string;
}

const FONT_STACK =
  '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", -apple-system, BlinkMacSystemFont, sans-serif';

function hashSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 1_000_000 + 1;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeOutCubic(t: number): number {
  const x = 1 - clamp01(t);
  return 1 - x * x * x;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function strokeDash(style: StrokeStyle): number[] | undefined {
  if (style === "dashed") return [8, 6];
  if (style === "dotted") return [2, 5];
  return undefined;
}

function buildInitialState(spec: DiagramElementSpec): RenderState {
  const { stroke, fill } = resolveColors(spec);
  const base: RenderState = {
    id: spec.id,
    type: spec.type,
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    fontSize: 18,
    textAlign: "left",
    stroke,
    fill,
    strokeWidth: spec.strokeWidth ?? 2,
    strokeStyle: spec.strokeStyle ?? "solid",
    roughness: spec.roughness ?? 1.15,
    opacity: spec.opacity ?? 100,
    reveal: 1,
    pulseScale: 1,
    seed: hashSeed(spec.id),
  };

  if (spec.type === "rectangle" || spec.type === "ellipse" || spec.type === "diamond") {
    return {
      ...base,
      x: spec.x,
      y: spec.y,
      w: spec.width,
      h: spec.height,
      label: spec.label,
      fontSize: spec.fontSize ?? 18,
    };
  }
  if (spec.type === "text") {
    return {
      ...base,
      x: spec.x,
      y: spec.y,
      text: spec.text,
      fontSize: spec.fontSize ?? 18,
      textAlign: spec.textAlign ?? "left",
    };
  }
  if (spec.type === "arrow") {
    return {
      ...base,
      from: spec.from,
      to: spec.to,
      via: spec.via ?? [],
      label: spec.label,
      fontSize: spec.fontSize ?? 15,
      startArrowhead: spec.startArrowhead ?? null,
      endArrowhead: spec.endArrowhead === undefined ? "arrow" : spec.endArrowhead,
    };
  }
  if (spec.type === "line") {
    return {
      ...base,
      points: spec.points,
      closed: Boolean(spec.closed),
    };
  }
  return base;
}

/** 计算给定时间点 t 的所有存活元素与流动信号。 */
function evaluateScene(timeline: CompiledTimeline, t: number): {
  elements: Map<string, RenderState>;
  order: string[];
  signals: SignalDot[];
} {
  const elements = new Map<string, RenderState>();
  const order: string[] = [];
  const signals: SignalDot[] = [];

  for (const ev of timeline.events) {
    if (t < ev.t0) continue;
    const rawProgress = ev.t1 > ev.t0 ? clamp01((t - ev.t0) / (ev.t1 - ev.t0)) : 1;
    const p = easeOutCubic(rawProgress);

    if (ev.kind === "add") {
      const state = buildInitialState(ev.element);
      if (ev.enter === "none") {
        state.reveal = 1;
      } else if (ev.enter === "fade") {
        state.opacity = state.opacity * p;
        state.reveal = 1;
      } else {
        state.reveal = p;
      }
      elements.set(state.id, state);
      order.push(state.id);
    } else if (ev.kind === "update") {
      const ids = Array.isArray(ev.update.id) ? ev.update.id : [ev.update.id];
      for (const id of ids) {
        const el = elements.get(id);
        if (!el) continue;
        const u = ev.update;
        if (typeof u.x === "number") el.x = lerp(el.x, u.x, p);
        if (typeof u.y === "number") el.y = lerp(el.y, u.y, p);
        if (typeof u.dx === "number") el.x += u.dx * p;
        if (typeof u.dy === "number") el.y += u.dy * p;
        if (typeof u.width === "number") el.w = lerp(el.w, u.width, p);
        if (typeof u.height === "number") el.h = lerp(el.h, u.height, p);
        if (typeof u.opacity === "number") el.opacity = lerp(el.opacity, u.opacity, p);
        if (p >= 0.45) {
          if (typeof u.label === "string") el.label = u.label;
          if (typeof u.text === "string") el.text = u.text;
          if (u.strokeStyle) el.strokeStyle = u.strokeStyle;
          if (u.color || u.strokeColor || u.backgroundColor) {
            const colors = resolveColors({
              color: u.color,
              strokeColor: u.strokeColor,
              backgroundColor: u.backgroundColor,
              type: el.type,
            });
            if (u.color || u.strokeColor) el.stroke = colors.stroke;
            if (u.color || u.backgroundColor) el.fill = colors.fill;
          }
        }
      }
    } else if (ev.kind === "remove") {
      for (const id of ev.ids) {
        const el = elements.get(id);
        if (!el) continue;
        if (rawProgress >= 1) {
          elements.delete(id);
        } else {
          el.opacity = el.opacity * (1 - p);
        }
      }
    } else if (ev.kind === "pulse") {
      if (rawProgress < 1) {
        const wave = Math.sin(rawProgress * Math.PI);
        for (const id of ev.ids) {
          const el = elements.get(id);
          if (!el) continue;
          el.pulseScale = Math.max(el.pulseScale, 1 + 0.08 * wave);
        }
      }
    } else if (ev.kind === "send") {
      if (rawProgress < 1) {
        const color =
          typeof ev.color === "string" && ev.color in DIAGRAM_PALETTE
            ? DIAGRAM_PALETTE[ev.color as DiagramColor].stroke
            : ev.color ?? DIAGRAM_PALETTE.red.stroke;
        for (const id of ev.along) {
          signals.push({
            along: id,
            progress: ev.reverse ? 1 - rawProgress : rawProgress,
            color,
          });
        }
      }
    }
  }

  return { elements, order, signals };
}

function polylineLength(pts: { x: number; y: number }[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1]!;
    const cur = pts[i]!;
    len += Math.hypot(cur.x - prev.x, cur.y - prev.y);
  }
  return len;
}

function pointOnPolyline(pts: { x: number; y: number }[], fraction: number): { x: number; y: number } {
  const first = pts[0];
  if (!first) return { x: 0, y: 0 };
  if (pts.length === 1) return first;
  const total = polylineLength(pts);
  if (total <= 1e-6) return first;
  const target = clamp01(fraction) * total;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1]!;
    const cur = pts[i]!;
    const seg = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    if (acc + seg >= target && seg > 0) {
      const k = (target - acc) / seg;
      return {
        x: lerp(prev.x, cur.x, k),
        y: lerp(prev.y, cur.y, k),
      };
    }
    acc += seg;
  }
  return pts[pts.length - 1]!;
}

function clipPolyline(pts: { x: number; y: number }[], fraction: number): { x: number; y: number }[] {
  if (fraction >= 0.999 || pts.length < 2) return pts;
  const total = polylineLength(pts);
  const target = clamp01(fraction) * total;
  const out: { x: number; y: number }[] = [pts[0]!];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1]!;
    const cur = pts[i]!;
    const seg = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    if (acc + seg >= target && seg > 0) {
      const k = (target - acc) / seg;
      out.push({
        x: lerp(prev.x, cur.x, k),
        y: lerp(prev.y, cur.y, k),
      });
      return out;
    }
    out.push(cur);
    acc += seg;
  }
  return out;
}

function wrapText(text: string, maxWidth: number, fontSize: number): string[] {
  const result: string[] = [];
  for (const para of text.split("\n")) {
    if (!para) {
      result.push("");
      continue;
    }
    if (measureTextEm(para) * fontSize <= maxWidth) {
      result.push(para);
      continue;
    }
    let current = "";
    for (const ch of para) {
      const next = current + ch;
      if (current && measureTextEm(next) * fontSize > maxWidth) {
        result.push(current);
        current = ch;
      } else {
        current = next;
      }
    }
    if (current) result.push(current);
  }
  return result;
}

function drawArrowhead(
  ctx: CanvasRenderingContext2D,
  from: { x: number; y: number },
  tip: { x: number; y: number },
  kind: "arrow" | "dot" | null,
  color: string,
) {
  if (!kind) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  if (kind === "dot") {
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const len = 11;
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(tip.x - len * Math.cos(angle - 0.45), tip.y - len * Math.sin(angle - 0.45));
  ctx.lineTo(tip.x, tip.y);
  ctx.lineTo(tip.x - len * Math.cos(angle + 0.45), tip.y - len * Math.sin(angle + 0.45));
  ctx.stroke();
  ctx.restore();
}

export interface RenderOptions {
  /** 是否在底部绘制当前时刻字幕（静止预览帧通常关闭，播放时开启）。 */
  showCaption?: boolean;
  /** 逻辑像素画布背景色，默认暖纸色。 */
  background?: string;
}

/** 将指定时间点的图解画面渲染到 Canvas。 */
export function renderDiagramFrame(
  canvas: HTMLCanvasElement,
  script: DiagramScript,
  timeline: CompiledTimeline,
  t: number,
  options: RenderOptions = {},
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const scaleX = canvas.width / DIAGRAM_WIDTH;
  const scaleY = canvas.height / DIAGRAM_HEIGHT;
  ctx.save();
  ctx.scale(scaleX, scaleY);

  // 纸感底色 + 极细微点阵
  ctx.fillStyle = options.background ?? "#fdfbf7";
  ctx.fillRect(0, 0, DIAGRAM_WIDTH, DIAGRAM_HEIGHT);

  fillDotGrid(ctx);

  // 顶部小标题
  if (script.title?.trim()) {
    ctx.save();
    ctx.fillStyle = "#5b574f";
    ctx.font = `600 18px ${FONT_STACK}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(script.title.trim(), DIAGRAM_WIDTH / 2, 16);
    ctx.restore();
  }

  const rc = getRoughCanvas(canvas);
  const { elements, order, signals } = evaluateScene(timeline, t);

  const lookupBox = (id: string) => {
    const el = elements.get(id);
    if (!el) return null;
    if (el.type === "rectangle" || el.type === "ellipse" || el.type === "diamond") {
      return { type: el.type, box: { x: el.x, y: el.y, w: el.w, h: el.h } };
    }
    if (el.type === "text" && el.text) {
      const w = Math.max(24, measureTextEm(el.text) * el.fontSize);
      const h = el.fontSize * 1.32;
      const shift = el.textAlign === "center" ? w / 2 : el.textAlign === "right" ? w : 0;
      return { type: el.type, box: { x: el.x - shift, y: el.y, w, h } };
    }
    return null;
  };

  const resolvedPaths = new Map<string, { x: number; y: number }[]>();

  for (const id of order) {
    const el = elements.get(id);
    if (!el || el.opacity <= 0.5 || el.reveal <= 0.01) continue;

    ctx.save();
    ctx.globalAlpha = clamp01(el.opacity / 100) * (el.type === "text" ? 1 : clamp01(el.reveal * 1.35));

    const roughOpts = {
      seed: el.seed,
      stroke: el.stroke,
      fill: el.fill === "transparent" ? undefined : el.fill,
      fillStyle: "solid" as const,
      strokeWidth: el.strokeWidth * (el.pulseScale > 1 ? 1.35 : 1),
      strokeLineDash: strokeDash(el.strokeStyle),
      roughness: el.roughness,
      bowing: 1,
    };

    if (el.type === "rectangle" || el.type === "ellipse" || el.type === "diamond") {
      const cx = el.x + el.w / 2;
      const cy = el.y + el.h / 2;
      const animScale = el.pulseScale * lerp(0.92, 1, el.reveal);
      ctx.translate(cx, cy);
      ctx.scale(animScale, animScale);
      ctx.translate(-cx, -cy);

      if (el.type === "rectangle") {
        rc.rectangle(el.x, el.y, el.w, el.h, roughOpts);
      } else if (el.type === "ellipse") {
        rc.ellipse(cx, cy, el.w, el.h, roughOpts);
      } else {
        rc.polygon(
          [
            [cx, el.y],
            [el.x + el.w, cy],
            [cx, el.y + el.h],
            [el.x, cy],
          ],
          roughOpts,
        );
      }

      if (el.label) {
        const maxW = Math.max(24, el.w * (el.type === "rectangle" ? 0.88 : 0.68));
        const lines = wrapText(el.label, maxW, el.fontSize);
        const lineH = el.fontSize * 1.3;
        const startY = cy - ((lines.length - 1) * lineH) / 2;
        ctx.fillStyle = el.stroke;
        ctx.font = `500 ${el.fontSize}px ${FONT_STACK}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        lines.forEach((line, idx) => {
          ctx.fillText(line, cx, startY + idx * lineH);
        });
      }
    } else if (el.type === "text" && el.text) {
      const full = el.text;
      const visibleCount = Math.max(1, Math.round(full.length * el.reveal));
      const shown = full.slice(0, visibleCount);
      const lines = shown.split("\n");
      const lineH = el.fontSize * 1.32;
      ctx.fillStyle = el.stroke;
      ctx.font = `500 ${el.fontSize}px ${FONT_STACK}`;
      ctx.textAlign = el.textAlign;
      ctx.textBaseline = "top";
      lines.forEach((line, idx) => {
        ctx.fillText(line, el.x, el.y + idx * lineH);
      });
    } else if (el.type === "arrow" && el.from !== undefined && el.to !== undefined) {
      const fullPath = resolveArrowPolyline({ from: el.from, to: el.to, via: el.via }, lookupBox);
      if (fullPath && fullPath.length >= 2) {
        resolvedPaths.set(el.id, fullPath);
        const drawn = clipPolyline(fullPath, el.reveal);
        if (drawn.length >= 2) {
          rc.linearPath(
            drawn.map((p) => [p.x, p.y] as [number, number]),
            { ...roughOpts, fill: undefined },
          );
          if (el.reveal > 0.82 && el.endArrowhead) {
            drawArrowhead(ctx, drawn[drawn.length - 2]!, drawn[drawn.length - 1]!, el.endArrowhead, el.stroke);
          }
          if (el.reveal > 0.2 && el.startArrowhead) {
            drawArrowhead(ctx, drawn[1]!, drawn[0]!, el.startArrowhead, el.stroke);
          }
        }
        if (el.label && el.reveal > 0.6) {
          const mid = pointOnPolyline(fullPath, 0.5);
          ctx.font = `500 ${el.fontSize}px ${FONT_STACK}`;
          const tw = ctx.measureText(el.label).width;
          const padX = 6;
          const boxH = el.fontSize + 8;
          ctx.fillStyle = "rgba(253, 251, 247, 0.92)";
          ctx.fillRect(mid.x - tw / 2 - padX, mid.y - boxH / 2, tw + padX * 2, boxH);
          ctx.fillStyle = el.stroke;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(el.label, mid.x, mid.y);
        }
      }
    } else if (el.type === "line" && el.points && el.points.length >= 2) {
      const fullPath = el.points.map(([x, y]) => ({ x, y }));
      resolvedPaths.set(el.id, fullPath);
      const drawn = clipPolyline(fullPath, el.reveal);
      if (el.closed && el.reveal >= 0.98) {
        rc.polygon(el.points, roughOpts);
      } else if (drawn.length >= 2) {
        rc.linearPath(
          drawn.map((p) => [p.x, p.y] as [number, number]),
          { ...roughOpts, fill: undefined },
        );
      }
    }

    ctx.restore();
  }

  // 绘制沿连线流动的信号光点
  for (const sig of signals) {
    const path = resolvedPaths.get(sig.along);
    if (!path || path.length < 2) continue;
    const pt = pointOnPolyline(path, sig.progress);
    ctx.save();
    ctx.fillStyle = sig.color;
    ctx.globalAlpha = 0.25;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.95;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 底部字幕条
  if (options.showCaption) {
    const caption = activeCaptionAt(timeline, t);
    if (caption) {
      ctx.save();
      const fontSize = 18;
      ctx.font = `500 ${fontSize}px ${FONT_STACK}`;
      const maxWidth = DIAGRAM_WIDTH - 96;
      const lines = wrapText(caption, maxWidth, fontSize).slice(0, 2);
      const textWidth = Math.max(...lines.map((line) => ctx.measureText(line).width));
      const padX = 18;
      const padY = 9;
      const lineH = fontSize * 1.35;
      const boxW = Math.min(DIAGRAM_WIDTH - 48, textWidth + padX * 2);
      const boxH = lines.length * lineH + padY * 2 - 4;
      const boxX = (DIAGRAM_WIDTH - boxW) / 2;
      const boxY = DIAGRAM_HEIGHT - boxH - 14;

      ctx.fillStyle = "rgba(38, 35, 31, 0.84)";
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, boxH, 10);
      ctx.fill();

      ctx.fillStyle = "#faf8f3";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      lines.forEach((line, idx) => {
        ctx.fillText(line, DIAGRAM_WIDTH / 2, boxY + padY + lineH * (idx + 0.5) - 2);
      });
      ctx.restore();
    }
  }

  ctx.restore();
}
