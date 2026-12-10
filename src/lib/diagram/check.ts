import {
  DIAGRAM_CAPTION_FLOOR,
  DIAGRAM_HEIGHT,
  DIAGRAM_PALETTE,
  DIAGRAM_WIDTH,
  type DiagramCheckReport,
  type DiagramElementSpec,
  type DiagramScript,
  type ElementType,
  type Point,
  type TextAlign,
} from "./types";
import { findPhraseTokens, measureMultilineBox, measureTextEm, tokenizeText } from "./text";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Pt {
  x: number;
  y: number;
}

interface LiveElement {
  id: string;
  type: ElementType;
  box: Box | null;
  align?: TextAlign;
  fontSize?: number;
  labelled?: boolean;
  opacity: number;
  arrow?: {
    from: string | Point;
    to: string | Point;
    via: Point[];
  };
  points?: Point[];
}

const SHAPE_TYPES = new Set<string>(["rectangle", "ellipse", "diamond"]);
const ALL_TYPES = new Set<string>(["rectangle", "ellipse", "diamond", "text", "arrow", "line"]);
const VERBS = ["add", "update", "remove", "pulse", "send"] as const;
const COLOR_HEX = /^(transparent|#[0-9a-f]{3}|#[0-9a-f]{6}|#[0-9a-f]{8})$/i;
const LABEL_ROOM: Record<string, number> = { rectangle: 0.94, ellipse: 0.72, diamond: 0.54 };

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPt = (v: unknown): v is Point =>
  Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]);

function alignShift(w: number, align?: TextAlign): number {
  if (align === "center") return w / 2;
  if (align === "right") return w;
  return 0;
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function inside(inner: Box, outer: Box): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.w <= outer.x + outer.w &&
    inner.y + inner.h <= outer.y + outer.h
  );
}

function overlapAreaRatio(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  const minArea = Math.min(a.w * a.h, b.w * b.h);
  return minArea > 0 ? (w * h) / minArea : 0;
}

/** 线段 ab 与 cd 在端点之外是否相交。 */
function segmentCrossing(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
  const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
  const margin = 0.05;
  if (t > margin && t < 1 - margin && u > margin && u < 1 - margin) {
    return { x: a.x + t * rx, y: a.y + t * ry };
  }
  return null;
}

/** Liang-Barsky 裁剪：计算线段 ab 落在矩形 box 内的长度。 */
function segmentInsideLength(a: Pt, b: Pt, box: Box): number {
  let lo = 0;
  let hi = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const checks: [number, number][] = [
    [-dx, a.x - box.x],
    [dx, box.x + box.w - a.x],
    [-dy, a.y - box.y],
    [dy, box.y + box.h - a.y],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return 0;
      continue;
    }
    const r = q / p;
    if (p < 0) lo = Math.max(lo, r);
    else hi = Math.min(hi, r);
  }
  return hi > lo ? (hi - lo) * Math.hypot(dx, dy) : 0;
}

/** 从元素轮廓沿指向 target 的方向求锚点，与渲染层共用同一几何规则。 */
export function shapeBoundaryPoint(
  shape: { type: ElementType; x: number; y: number; w: number; h: number },
  target: Pt,
): Pt {
  const cx = shape.x + shape.w / 2;
  const cy = shape.y + shape.h / 2;
  const dx = target.x - cx;
  const dy = target.y - cy;
  if (Math.hypot(dx, dy) < 1e-6) return { x: cx, y: cy };
  const hw = shape.w / 2;
  const hh = shape.h / 2;
  if (shape.type === "ellipse") {
    const scale = 1 / Math.hypot(dx / Math.max(1, hw), dy / Math.max(1, hh));
    return { x: cx + dx * scale, y: cy + dy * scale };
  }
  if (shape.type === "diamond") {
    const denom = Math.abs(dx) / Math.max(1, hw) + Math.abs(dy) / Math.max(1, hh);
    const scale = denom > 0 ? 1 / denom : 0;
    return { x: cx + dx * scale, y: cy + dy * scale };
  }
  const tx = Math.abs(dx) > 1e-6 ? hw / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 1e-6 ? hh / Math.abs(dy) : Infinity;
  const scale = Math.min(tx, ty);
  return { x: cx + dx * scale, y: cy + dy * scale };
}

export function resolveArrowPolyline(
  arrow: { from: string | Point; to: string | Point; via?: Point[] },
  lookup: (id: string) => { type: ElementType; box: Box } | null,
): Pt[] | null {
  const via = (arrow.via ?? []).map(([x, y]) => ({ x, y }));
  const endCenter = (end: string | Point): { pt: Pt; shape?: { type: ElementType; box: Box } } | null => {
    if (Array.isArray(end)) return { pt: { x: end[0], y: end[1] } };
    const found = lookup(end);
    if (!found) return null;
    return {
      pt: { x: found.box.x + found.box.w / 2, y: found.box.y + found.box.h / 2 },
      shape: found,
    };
  };
  const startInfo = endCenter(arrow.from);
  const endInfo = endCenter(arrow.to);
  if (!startInfo || !endInfo) return null;

  const firstTarget = via[0] ?? endInfo.pt;
  const lastTarget = via[via.length - 1] ?? startInfo.pt;

  const startPt = startInfo.shape
    ? shapeBoundaryPoint(
        {
          type: startInfo.shape.type,
          x: startInfo.shape.box.x,
          y: startInfo.shape.box.y,
          w: startInfo.shape.box.w,
          h: startInfo.shape.box.h,
        },
        firstTarget,
      )
    : startInfo.pt;

  const endPt = endInfo.shape
    ? shapeBoundaryPoint(
        {
          type: endInfo.shape.type,
          x: endInfo.shape.box.x,
          y: endInfo.shape.box.y,
          w: endInfo.shape.box.w,
          h: endInfo.shape.box.h,
        },
        lastTarget,
      )
    : endInfo.pt;

  return [startPt, ...via, endPt];
}

function spanText(box: Box): string {
  return `x ${Math.round(box.x)}..${Math.round(box.x + box.w)}, y ${Math.round(box.y)}..${Math.round(box.y + box.h)}`;
}

/**
 * 静态校验图解剧本（参考 Drawcast src/format/check.ts）。
 * - errors：渲染器无法执行或会造成严重遮挡，必须修复。
 * - warnings：可渲染但影响观感的几何排版缺陷（半重叠、文字溢出、箭头穿框/交叉、掉入字幕区）。
 */
export function checkDiagramScript(input: unknown): DiagramCheckReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const fail = (where: string, msg: string) => errors.push(`${where}: ${msg}`);
  const warn = (where: string, msg: string) => warnings.push(`${where}: ${msg}`);

  if (!isObj(input)) {
    return { errors: ["script: 必须是 JSON 对象。"], warnings };
  }
  const script = input as Partial<DiagramScript> & Record<string, unknown>;
  if (script.diagram !== 1) {
    fail("script", `"diagram" 必须为 1。`);
  }
  if (!Array.isArray(script.steps) || script.steps.length === 0) {
    return { errors: [...errors, `script: "steps" 必须是非空数组。`], warnings };
  }
  if (script.steps.length > 12) {
    warn("script", `步骤过多（${script.steps.length} 步），建议精简到 3~8 步，突出核心结论。`);
  }

  const live = new Map<string, LiveElement>();
  const usedIds = new Set<string>();

  const lookupShape = (id: string) => {
    const el = live.get(id);
    if (!el || !el.box) return null;
    return { type: el.type, box: el.box };
  };

  const checkColorFields = (where: string, obj: Record<string, unknown>) => {
    if (obj.color !== undefined && (typeof obj.color !== "string" || !(obj.color in DIAGRAM_PALETTE))) {
      fail(where, `color 必须是 ${Object.keys(DIAGRAM_PALETTE).join(" / ")} 之一。`);
    }
    for (const key of ["strokeColor", "backgroundColor"] as const) {
      if (obj[key] !== undefined && (typeof obj[key] !== "string" || !COLOR_HEX.test(obj[key]))) {
        fail(where, `${key} 必须是合法十六进制颜色或 "transparent"。`);
      }
    }
  };

  const checkPlacement = (where: string, el: LiveElement) => {
    const box = el.box;
    if (!box || el.opacity === 0) return;

    if (box.x < 12 || box.y < 12 || box.x + box.w > DIAGRAM_WIDTH - 12 || box.y + box.h > DIAGRAM_HEIGHT - 12) {
      warn(where, `元素 "${el.id}" 超出安全画布边界（${DIAGRAM_WIDTH}x${DIAGRAM_HEIGHT}），当前区域 ${spanText(box)}。`);
    } else if (box.y + box.h > DIAGRAM_CAPTION_FLOOR) {
      warn(where, `元素 "${el.id}" 落入底部字幕区（y > ${DIAGRAM_CAPTION_FLOOR}），请把 y 往上移动。`);
    }

    for (const [otherId, other] of live) {
      if (otherId === el.id || !other.box || other.opacity === 0) continue;
      if (el.type === "line" || other.type === "line") continue;
      if (!overlaps(box, other.box)) continue;

      if (el.type === "text" && other.type === "text") {
        if (overlapAreaRatio(box, other.box) >= 0.35) {
          fail(where, `文本 "${el.id}" 与 "${otherId}" 严重重叠，请拉开坐标或缩短文字。`);
        } else {
          warn(where, `文本 "${el.id}" 与 "${otherId}" 局部重叠，建议错开位置。`);
        }
        continue;
      }

      if (!inside(box, other.box) && !inside(other.box, box)) {
        warn(where, `"${el.id}" (${spanText(box)}) 与 "${otherId}" (${spanText(other.box)}) 半重叠，请留出约 28~40 单位间距或完全嵌套。`);
      }
    }
  };

  const checkArrowGeometry = (where: string, id: string) => {
    const cur = live.get(id);
    if (!cur?.arrow) return;
    const path = resolveArrowPolyline(cur.arrow, lookupShape);
    if (!path || path.length < 2) return;
    const ends = new Set<string>(
      [cur.arrow.from, cur.arrow.to].filter((v): v is string => typeof v === "string"),
    );

    for (const [otherId, other] of live) {
      if (otherId === id) continue;
      if (other.arrow) {
        const sharesEnd =
          (typeof other.arrow.from === "string" && ends.has(other.arrow.from)) ||
          (typeof other.arrow.to === "string" && ends.has(other.arrow.to));
        if (sharesEnd) continue;
        const otherPath = resolveArrowPolyline(other.arrow, lookupShape);
        if (!otherPath) continue;
        let crossed = false;
        for (let i = 1; i < path.length && !crossed; i++) {
          const p0 = path[i - 1]!;
          const p1 = path[i]!;
          for (let j = 1; j < otherPath.length; j++) {
            const pt = segmentCrossing(p0, p1, otherPath[j - 1]!, otherPath[j]!);
            if (pt) {
              warn(
                where,
                `箭头 "${id}" 与箭头 "${otherId}" 在 (${Math.round(pt.x)}, ${Math.round(pt.y)}) 交叉，建议调整节点位置或用 "via" 绕行。`,
              );
              crossed = true;
              break;
            }
          }
        }
      } else if (other.box && other.opacity > 0 && !ends.has(otherId) && other.type !== "line") {
        // 如果箭头端点位于容器内部，不视为穿框
        const first = path[0]!;
        const last = path[path.length - 1]!;
        const startsIn =
          first.x >= other.box.x &&
          first.x <= other.box.x + other.box.w &&
          first.y >= other.box.y &&
          first.y <= other.box.y + other.box.h;
        const endsIn =
          last.x >= other.box.x &&
          last.x <= other.box.x + other.box.w &&
          last.y >= other.box.y &&
          last.y <= other.box.y + other.box.h;
        if (startsIn || endsIn) continue;

        const shrunk: Box = {
          x: other.box.x + 4,
          y: other.box.y + 4,
          w: Math.max(1, other.box.w - 8),
          h: Math.max(1, other.box.h - 8),
        };
        for (let i = 1; i < path.length; i++) {
          if (segmentInsideLength(path[i - 1]!, path[i]!, shrunk) > 8) {
            warn(
              where,
              `箭头 "${id}" 穿过了非端点元素 "${otherId}" (${spanText(other.box)})，建议移动节点或用 "via" 绕开。`,
            );
            break;
          }
        }
      }
    }
  };

  const addElement = (where: string, raw: unknown) => {
    if (!isObj(raw)) {
      fail(where, "元素必须是对象。");
      return;
    }
    const spec = raw as Partial<DiagramElementSpec> & Record<string, unknown>;
    const type = spec.type;
    if (typeof type !== "string" || !ALL_TYPES.has(type)) {
      fail(where, `未知元素类型 ${JSON.stringify(type)}。`);
      return;
    }
    if (typeof spec.id !== "string" || !spec.id.trim()) {
      fail(where, `元素缺少字符串 id。`);
      return;
    }
    if (usedIds.has(spec.id)) {
      fail(where, `元素 id "${spec.id}" 重复，请使用唯一 id。`);
      return;
    }
    usedIds.add(spec.id);
    checkColorFields(where, spec);

    const opacity = isNum(spec.opacity) ? spec.opacity : 100;

    if (SHAPE_TYPES.has(type)) {
      if (!isNum(spec.x) || !isNum(spec.y) || !isNum(spec.width) || !isNum(spec.height)) {
        fail(where, `形状 "${spec.id}" 需要数值型 x, y, width, height。`);
        return;
      }
      if (spec.width <= 0 || spec.height <= 0) {
        fail(where, `形状 "${spec.id}" 的 width 和 height 必须大于 0。`);
        return;
      }
      const fontSize = isNum(spec.fontSize) ? spec.fontSize : 18;
      if (typeof spec.label === "string" && spec.label.trim()) {
        const room = Math.max(16, spec.width * (LABEL_ROOM[type] ?? 0.9) - 20);
        const lines = spec.label
          .split("\n")
          .reduce((count, line) => count + Math.max(1, Math.ceil((measureTextEm(line) * fontSize) / room)), 0);
        const neededH = lines * fontSize * 1.32 + 16;
        const maxH = spec.height * (type === "rectangle" ? 1 : 0.78);
        if (neededH > maxH) {
          warn(
            where,
            `形状 "${spec.id}" 的文字 "${spec.label}" 约需 ${lines} 行，容易溢出框体，请加宽/加高形状或精简文字。`,
          );
        }
      }
      const el: LiveElement = {
        id: spec.id,
        type: type as ElementType,
        box: { x: spec.x, y: spec.y, w: spec.width, h: spec.height },
        fontSize,
        labelled: typeof spec.label === "string" && spec.label.length > 0,
        opacity,
      };
      checkPlacement(where, el);
      live.set(el.id, el);
      return;
    }

    if (type === "text") {
      if (typeof spec.text !== "string" || !spec.text.trim()) {
        fail(where, `文本 "${spec.id}" 缺少非空 text。`);
        return;
      }
      if (!isNum(spec.x) || !isNum(spec.y)) {
        fail(where, `文本 "${spec.id}" 需要数值型 x, y。`);
        return;
      }
      const fontSize = isNum(spec.fontSize) ? spec.fontSize : 18;
      const align = (spec.textAlign === "center" || spec.textAlign === "right" ? spec.textAlign : "left") as TextAlign;
      const size = measureMultilineBox(spec.text, fontSize);
      const el: LiveElement = {
        id: spec.id,
        type: "text",
        box: { x: spec.x - alignShift(size.w, align), y: spec.y, w: size.w, h: size.h },
        align,
        fontSize,
        opacity,
      };
      checkPlacement(where, el);
      live.set(el.id, el);
      return;
    }

    if (type === "arrow") {
      const checkEnd = (name: string, end: unknown): string | Point | null => {
        if (isPt(end)) return end;
        if (typeof end === "string") {
          const target = live.get(end);
          if (!target) {
            fail(where, `箭头 "${spec.id}" 的 ${name} 引用了 "${end}"，但它尚未添加到画布。请先添加两端元素再连线。`);
            return null;
          }
          if (!target.box) {
            fail(where, `箭头 "${spec.id}" 的 ${name} 不能附着在 ${target.type} "${end}" 上，请改用坐标点 [x, y]。`);
            return null;
          }
          return end;
        }
        fail(where, `箭头 "${spec.id}" 的 ${name} 必须是元素 id 或坐标 [x, y]。`);
        return null;
      };
      const from = checkEnd("from", spec.from);
      const to = checkEnd("to", spec.to);
      if (from && to && typeof from === "string" && from === to) {
        fail(where, `箭头 "${spec.id}" 的起点和终点不能是同一个元素。`);
      }
      const via: Point[] = [];
      if (spec.via !== undefined) {
        if (!Array.isArray(spec.via) || !spec.via.every(isPt)) {
          fail(where, `箭头 "${spec.id}" 的 via 必须是坐标点数组 [[x, y], ...]。`);
        } else {
          via.push(...spec.via);
        }
      }
      if (from && to) {
        live.set(spec.id, {
          id: spec.id,
          type: "arrow",
          box: null,
          labelled: typeof spec.label === "string" && spec.label.length > 0,
          opacity,
          arrow: { from, to, via },
        });
        checkArrowGeometry(where, spec.id);
      }
      return;
    }

    // line
    const pts = spec.points;
    if (!Array.isArray(pts) || pts.length < 2 || !pts.every(isPt)) {
      fail(where, `线条 "${spec.id}" 需要至少两个坐标点 points。`);
      return;
    }
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    live.set(spec.id, {
      id: spec.id,
      type: "line",
      box: {
        x: Math.min(...xs),
        y: Math.min(...ys),
        w: Math.max(1, Math.max(...xs) - Math.min(...xs)),
        h: Math.max(1, Math.max(...ys) - Math.min(...ys)),
      },
      opacity,
      points: pts,
    });
  };

  const applyUpdate = (where: string, raw: unknown) => {
    if (!isObj(raw)) {
      fail(where, "update 项必须是对象。");
      return;
    }
    checkColorFields(where, raw);
    const ids = Array.isArray(raw.id) ? raw.id : [raw.id];
    if (ids.length === 0) {
      fail(where, "update 缺少目标 id。");
      return;
    }
    for (const targetId of ids) {
      if (typeof targetId !== "string" || !live.has(targetId)) {
        fail(where, `update 引用了画布上不存在的元素 ${JSON.stringify(targetId)}。`);
        continue;
      }
      const el = live.get(targetId)!;
      if (isNum(raw.opacity)) el.opacity = raw.opacity;
      if (el.box) {
        const dx = isNum(raw.dx) ? raw.dx : 0;
        const dy = isNum(raw.dy) ? raw.dy : 0;
        let w = isNum(raw.width) && raw.width > 0 ? raw.width : el.box.w;
        let h = isNum(raw.height) && raw.height > 0 ? raw.height : el.box.h;
        if (el.type === "text" && typeof raw.text === "string") {
          const size = measureMultilineBox(raw.text, el.fontSize ?? 18);
          w = size.w;
          h = size.h;
        }
        const baseX = isNum(raw.x) ? raw.x : el.box.x + alignShift(el.box.w, el.align);
        const baseY = isNum(raw.y) ? raw.y : el.box.y;
        el.box = { x: baseX - alignShift(w, el.align) + dx, y: baseY + dy, w, h };
        checkPlacement(where, el);
      }
    }
  };

  script.steps.forEach((rawStep, si) => {
    const stepWhere = `step ${si + 1}`;
    if (!isObj(rawStep)) {
      fail(stepWhere, "每个 step 必须是对象。");
      return;
    }
    const say = typeof rawStep.say === "string" ? rawStep.say : "";
    const words = say ? tokenizeText(say) : [];
    const actions = Array.isArray(rawStep.do) ? rawStep.do : [];
    if (!say.trim() && actions.length === 0) {
      fail(stepWhere, `step 至少需要 "say" 或 "do"。`);
      return;
    }

    let anchor = 0;
    let lastNumAt = 0;
    actions.forEach((rawAction, ai) => {
      const actionWhere = `${stepWhere}, action ${ai + 1}`;
      if (!isObj(rawAction)) {
        fail(actionWhere, "action 必须是对象。");
        return;
      }
      const matchedVerbs = VERBS.filter((v) => rawAction[v] !== undefined);
      if (matchedVerbs.length !== 1) {
        fail(actionWhere, `每个 action 必须且只能包含一个动词：${VERBS.join(" / ")}。`);
        return;
      }

      if (typeof rawAction.at === "string") {
        const phrase = tokenizeText(rawAction.at);
        if (!say.trim()) {
          fail(actionWhere, `"at": ${JSON.stringify(rawAction.at)} 引用了字幕短语，但本步没有 "say"。`);
        } else if (phrase.length === 0 || findPhraseTokens(phrase, words) < 0) {
          fail(actionWhere, `"at": ${JSON.stringify(rawAction.at)} 不在本步 "say" 中，请直接从 "say" 复制原词。`);
        } else {
          const idx = findPhraseTokens(phrase, words, anchor);
          if (idx < 0) {
            fail(actionWhere, `"at": ${JSON.stringify(rawAction.at)} 出现在上一个动作的词之前，请按讲述顺序排列动作。`);
          } else {
            anchor = idx;
          }
        }
      } else if (isNum(rawAction.at)) {
        if (rawAction.at < lastNumAt) {
          fail(actionWhere, `"at": ${rawAction.at} 早于上一个动作的时间点 ${lastNumAt}。`);
        } else {
          lastNumAt = rawAction.at;
        }
      }

      if (rawAction.add !== undefined) {
        const list = Array.isArray(rawAction.add) ? rawAction.add : [rawAction.add];
        if (list.length === 0) fail(actionWhere, `"add" 不能为空数组。`);
        for (const el of list) addElement(actionWhere, el);
      } else if (rawAction.update !== undefined) {
        const list = Array.isArray(rawAction.update) ? rawAction.update : [rawAction.update];
        if (list.length === 0) fail(actionWhere, `"update" 不能为空数组。`);
        for (const u of list) applyUpdate(actionWhere, u);
      } else if (rawAction.remove !== undefined) {
        const ids = Array.isArray(rawAction.remove) ? rawAction.remove : [rawAction.remove];
        for (const target of ids) {
          if (typeof target !== "string" || !live.has(target)) {
            fail(actionWhere, `remove 引用了不存在的元素 ${JSON.stringify(target)}。`);
          } else {
            live.delete(target);
          }
        }
      } else if (rawAction.pulse !== undefined) {
        const ids = Array.isArray(rawAction.pulse) ? rawAction.pulse : [rawAction.pulse];
        for (const target of ids) {
          if (typeof target !== "string" || !live.has(target)) {
            fail(actionWhere, `pulse 引用了不存在的元素 ${JSON.stringify(target)}。`);
          }
        }
      } else if (rawAction.send !== undefined) {
        const rawSend = rawAction.send;
        const along = isObj(rawSend) ? rawSend.along : rawSend;
        const ids = Array.isArray(along) ? along : [along];
        for (const target of ids) {
          if (typeof target !== "string" || !live.has(target)) {
            fail(actionWhere, `send 引用了不存在的连线 ${JSON.stringify(target)}。`);
          } else {
            const el = live.get(target)!;
            if (el.type !== "arrow" && el.type !== "line") {
              fail(actionWhere, `send 只能沿着 arrow 或 line 流动，"${target}" 是 ${el.type}。`);
            }
          }
        }
      }
    });
  });

  if (usedIds.size === 0) {
    fail("script", "剧本没有绘制任何元素。");
  }

  return { errors, warnings };
}

export function formatCheckFeedback(report: DiagramCheckReport): string {
  const lines: string[] = [];
  for (const err of report.errors) lines.push(`错误: ${err}`);
  for (const w of report.warnings) lines.push(`警告: ${w}`);
  return lines.join("\n");
}
