import type { Contents, Rendition } from "epubjs";

export type PaginationAxis = "horizontal" | "vertical";

export interface NormalizePaginatedOptions {
  axis: PaginationAxis;
  /** 单栏正文可用宽度（像素），用于把水平分页里的 vw 单位收敛到单栏内。 */
  columnWidth?: number;
  /** 单页正文可用高度（像素），用于把竖排分页里的 vh 单位收敛到单页内。 */
  pageHeight?: number;
}

type StyledElement = HTMLElement | SVGElement;

const HORIZONTAL_VW_RE = /(?<![a-zA-Z0-9_-])(\d*\.?\d+)(?:d|s|l)?vw(?![a-zA-Z0-9_-])/gi;
const VERTICAL_VH_RE = /(?<![a-zA-Z0-9_-])(\d*\.?\d+)(?:d|s|l)?vh(?![a-zA-Z0-9_-])/gi;

const HORIZONTAL_SIZE_PROPS = ["width", "min-width", "max-width"] as const;
const VERTICAL_SIZE_PROPS = ["height", "min-height", "max-height"] as const;

const normalizedByDoc = new WeakMap<Document, Set<StyledElement>>();
const patchedLayouts = new WeakSet<object>();
const patchedManagers = new WeakSet<object>();

/**
 * 把分页展开轴上的视口单位（水平分页的 vw、竖排分页的 vh）改写为绑定单页尺寸的 CSS 变量，
 * 避免 epub.js 扩容 iframe 后视口单位跟着变大、形成无限撑宽循环。
 */
export function rewriteViewportUnitValue(value: string, axis: PaginationAxis): string | null {
  if (!value) return null;
  const re = axis === "horizontal" ? HORIZONTAL_VW_RE : VERTICAL_VH_RE;
  const cssVar = axis === "horizontal" ? "var(--bookdesk-page-vw)" : "var(--bookdesk-page-vh)";
  re.lastIndex = 0;
  if (!re.test(value)) return null;
  re.lastIndex = 0;
  return value.replace(re, (_match, amount: string) => `calc(${amount} * ${cssVar})`);
}

function isStyledElement(node: Element): node is StyledElement {
  return "style" in node && typeof (node as StyledElement).style?.setProperty === "function";
}

function establishesFixedContainingBlock(style: CSSStyleDeclaration): boolean {
  if (style.transform && style.transform !== "none") return true;
  if (style.perspective && style.perspective !== "none") return true;
  if (style.filter && style.filter !== "none") return true;
  const backdrop =
    style.getPropertyValue("backdrop-filter") ||
    style.getPropertyValue("-webkit-backdrop-filter");
  if (backdrop && backdrop !== "none") return true;
  const contain = style.getPropertyValue("contain");
  if (contain && /\b(layout|paint|strict|content)\b/.test(contain)) return true;
  const willChange = style.getPropertyValue("will-change");
  if (willChange && /\b(transform|perspective|filter)\b/.test(willChange)) return true;
  return false;
}

function hasContainedAncestor(
  el: Element,
  body: HTMLElement,
  position: "absolute" | "fixed",
  styles: Map<Element, CSSStyleDeclaration>,
  demoted: Set<Element>,
  win: Window,
): boolean {
  let parent = el.parentElement;
  while (parent && parent !== body) {
    if (!demoted.has(parent)) {
      let cs = styles.get(parent);
      if (!cs) {
        cs = win.getComputedStyle(parent);
        styles.set(parent, cs);
      }
      if (establishesFixedContainingBlock(cs)) return true;
      if (position === "absolute" && cs.position && cs.position !== "static") return true;
    }
    parent = parent.parentElement;
  }
  return false;
}

function rewriteStyleDeclaration(
  declaration: CSSStyleDeclaration,
  props: readonly string[],
  axis: PaginationAxis,
): number {
  let count = 0;
  for (const prop of props) {
    const raw = declaration.getPropertyValue(prop);
    if (!raw) continue;
    const rewritten = rewriteViewportUnitValue(raw, axis);
    if (rewritten && rewritten !== raw) {
      declaration.setProperty(prop, rewritten, declaration.getPropertyPriority(prop));
      count += 1;
    }
  }
  return count;
}

function walkCssRules(
  rules: CSSRuleList,
  props: readonly string[],
  axis: PaginationAxis,
): number {
  let count = 0;
  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i];
    if (!rule) continue;
    if ("style" in rule && (rule as CSSStyleRule).style) {
      count += rewriteStyleDeclaration((rule as CSSStyleRule).style, props, axis);
    }
    if ("cssRules" in rule && (rule as CSSGroupingRule).cssRules) {
      count += walkCssRules((rule as CSSGroupingRule).cssRules, props, axis);
    }
  }
  return count;
}

function normalizeViewportUnits(doc: Document, options: NormalizePaginatedOptions): number {
  const root = doc.documentElement;
  if (!root) return 0;
  if (options.columnWidth && options.columnWidth > 0) {
    root.style.setProperty("--bookdesk-page-vw", `${options.columnWidth / 100}px`);
  }
  if (options.pageHeight && options.pageHeight > 0) {
    root.style.setProperty("--bookdesk-page-vh", `${options.pageHeight / 100}px`);
  }

  const canRewrite =
    options.axis === "horizontal"
      ? Boolean(options.columnWidth && options.columnWidth > 0)
      : Boolean(options.pageHeight && options.pageHeight > 0);
  if (!canRewrite) return 0;

  const props = options.axis === "horizontal" ? HORIZONTAL_SIZE_PROPS : VERTICAL_SIZE_PROPS;
  let count = 0;

  const sheets = doc.styleSheets;
  if (sheets) {
    for (let i = 0; i < sheets.length; i += 1) {
      try {
        const rules = sheets[i]?.cssRules;
        if (rules) count += walkCssRules(rules, props, options.axis);
      } catch {
        /* 跨域或只读样式表跳过 */
      }
    }
  }

  if (doc.body) {
    const inlineElements = doc.body.querySelectorAll("[style]");
    for (let i = 0; i < inlineElements.length; i += 1) {
      const el = inlineElements[i];
      if (el && isStyledElement(el)) {
        count += rewriteStyleDeclaration(el.style, props, options.axis);
      }
    }
  }

  return count;
}

function applyAxisSizing(style: CSSStyleDeclaration, axis: PaginationAxis) {
  if (axis === "horizontal") {
    style.setProperty("max-width", "100%", "important");
    style.removeProperty("max-height");
  } else {
    style.setProperty("max-height", "100%", "important");
    style.setProperty("width", "auto", "important");
    style.removeProperty("max-width");
  }
}

/**
 * 修正会破坏 epub.js 多栏分页的文档样式，在不改变 DOM 结构和 CFI 路径的前提下：
 * 1. 把没有 body 内定位祖先包裹的 position: absolute / fixed 元素退回正常流，
 *    避免它们的包含块落到整个展开中的 iframe 视口，引发 ResizeObserver -> expand() 死循环或幽灵空白页。
 * 2. 清理配合绝对定位使用的负外边距与位移变换，保持扉页/版权页居中可见。
 * 3. 把分页展开轴上的 vw/vh 视口单位收敛到单页尺寸内。
 */
export function normalizePaginatedDocument(
  doc: Document,
  options: NormalizePaginatedOptions,
): number {
  const body = doc.body;
  const win = doc.defaultView;
  if (!body || !win) return 0;

  let changed = normalizeViewportUnits(doc, options);

  const bodyStyle = win.getComputedStyle(body);
  if (bodyStyle.position === "absolute" || bodyStyle.position === "fixed") {
    body.style.setProperty("position", "static", "important");
    changed += 1;
  }

  let alreadyNormalized = normalizedByDoc.get(doc);
  if (alreadyNormalized) {
    for (const el of alreadyNormalized) {
      if (doc.contains(el)) {
        applyAxisSizing(el.style, options.axis);
      }
    }
  }

  const styles = new Map<Element, CSSStyleDeclaration>();
  const demoted = new Set<Element>();
  const targets: Array<{
    el: StyledElement;
    textAlign: string;
    hasTransform: boolean;
  }> = [];

  // 第一遍只读：收集所有未受 body 内部包含块约束的 absolute/fixed 元素，避免读写交替触发抖动。
  const elements = body.querySelectorAll("*");
  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i];
    if (!el || !isStyledElement(el)) continue;
    const cs = win.getComputedStyle(el);
    styles.set(el, cs);
    if (cs.display === "none") continue;
    const pos = cs.position;
    if (pos !== "absolute" && pos !== "fixed") continue;
    if (hasContainedAncestor(el, body, pos, styles, demoted, win)) continue;
    demoted.add(el);
    targets.push({
      el,
      textAlign: cs.textAlign,
      hasTransform: Boolean(cs.transform && cs.transform !== "none"),
    });
  }

  if (targets.length === 0) return changed;

  if (!alreadyNormalized) {
    alreadyNormalized = new Set<StyledElement>();
    normalizedByDoc.set(doc, alreadyNormalized);
  }

  // 第二遍只写：退回文档流并清除绝对定位偏移，不改动任何节点层级以保留全部 EPUB CFI。
  for (const item of targets) {
    const { style } = item.el;
    style.setProperty("position", "static", "important");
    style.setProperty("top", "auto", "important");
    style.setProperty("right", "auto", "important");
    style.setProperty("bottom", "auto", "important");
    style.setProperty("left", "auto", "important");
    style.setProperty("box-sizing", "border-box", "important");
    applyAxisSizing(style, options.axis);
    if (item.hasTransform) {
      style.setProperty("transform", "none", "important");
    }
    alreadyNormalized.add(item.el);
    changed += 1;
  }

  // 第三遍仅对刚退回文档流的极少数目标检查负外边距：
  // 首次 layout.format 时 iframe 初始宽为 0，absolute 元素的百分比负 margin（如 margin-left: -40%）
  // 在退回 static 之前解析为 0px，退回 static 后才会按 body 栏宽解析出真实负值。
  const margins = targets.map((item) => {
    const cs = win.getComputedStyle(item.el);
    return {
      item,
      ml: parseFloat(cs.marginLeft) || 0,
      mr: parseFloat(cs.marginRight) || 0,
      mt: parseFloat(cs.marginTop) || 0,
      mb: parseFloat(cs.marginBottom) || 0,
    };
  });

  for (const { item, ml, mr, mt, mb } of margins) {
    const { style } = item.el;
    if (item.textAlign === "center" && ml < 0) {
      style.setProperty("margin-left", "auto", "important");
      style.setProperty("margin-right", "auto", "important");
    } else {
      if (ml < 0) style.setProperty("margin-left", "0", "important");
      if (mr < 0) style.setProperty("margin-right", "0", "important");
    }
    if (mt < 0) style.setProperty("margin-top", "0", "important");
    if (mb < 0) style.setProperty("margin-bottom", "0", "important");
  }

  return changed;
}

interface InternalContents extends Contents {
  writingMode: (mode?: string) => string;
}

interface InternalLayout {
  name?: string;
  _flow?: string;
  width: number;
  height: number;
  columnWidth: number;
  gap: number;
  divisor: number;
  format: (contents: InternalContents, section?: unknown, axis?: string) => unknown;
}

interface InternalView {
  section?: unknown;
}

interface InternalManager {
  isPaginated?: boolean;
  settings?: { axis?: string };
  container?: HTMLElement;
  layout?: { height?: number };
  views?: { first?: () => InternalView | undefined };
  prev?: () => unknown;
  scrollTo?: (x: number, y: number, silent?: boolean) => void;
}

interface InternalRendition {
  _layout?: InternalLayout;
  manager?: InternalManager;
  on: (event: string, listener: () => void) => void;
  off?: (event: string, listener: () => void) => void;
}

/**
 * 为 epub.js Rendition 安装分页稳定性补丁（同时覆盖全屏阅读与画布书卡）：
 * - 在 IframeView.render() 调用首次 expand() 之前，通过 layout.format 钩子规范化文档流，
 *   防止未包裹的 position: absolute/fixed 与视口单位触发 60fps 无限撑宽和空白翻页。
 * - 补齐 epub.js DefaultViewManager.prev() 在竖排分页跨回上一章时未滚动到末页的缺口。
 */
export function stabilizeRenditionPagination(rendition: Rendition): () => void {
  const internal = rendition as unknown as InternalRendition;

  const patch = () => {
    const layout = internal._layout;
    if (layout && typeof layout.format === "function" && !patchedLayouts.has(layout)) {
      patchedLayouts.add(layout);
      const originalFormat = layout.format.bind(layout);
      layout.format = (contents: InternalContents, section?: unknown, axis?: string) => {
        const result = originalFormat(contents, section, axis);
        try {
          if (layout.name !== "pre-paginated" && layout._flow === "paginated" && contents?.document) {
            const resolvedAxis: PaginationAxis =
              axis === "vertical" || axis === "horizontal"
                ? axis
                : contents.writingMode?.().startsWith("vertical")
                  ? "vertical"
                  : "horizontal";
            const columnWidth =
              layout.divisor > 1
                ? layout.columnWidth
                : Math.max(0, (layout.width || 0) - (layout.gap || 0));
            const pageHeight = Math.max(0, (layout.height || 0) - (layout.gap || 0));
            normalizePaginatedDocument(contents.document, {
              axis: resolvedAxis,
              columnWidth,
              pageHeight,
            });
          }
        } catch {
          /* 结构不标准的文档忽略，避免阻断章节渲染 */
        }
        return result;
      };
    }

    const manager = internal.manager;
    if (manager && typeof manager.prev === "function" && !patchedManagers.has(manager)) {
      patchedManagers.add(manager);
      const originalPrev = manager.prev.bind(manager);
      manager.prev = () => {
        const firstBefore = manager.views?.first?.()?.section;
        const result = originalPrev();
        if (!result || typeof (result as Promise<unknown>).then !== "function") {
          return result;
        }
        return (result as Promise<unknown>).then((value) => {
          const firstAfter = manager.views?.first?.()?.section;
          if (
            manager.isPaginated &&
            manager.settings?.axis === "vertical" &&
            firstAfter &&
            firstAfter !== firstBefore &&
            manager.container &&
            manager.layout?.height &&
            manager.layout.height > 0
          ) {
            const targetTop = Math.max(
              0,
              manager.container.scrollHeight - manager.layout.height,
            );
            manager.scrollTo?.(0, targetTop, true);
          }
          return value;
        });
      };
    }
  };

  patch();
  internal.on("started", patch);
  internal.on("layout", patch);

  return () => {
    internal.off?.("started", patch);
    internal.off?.("layout", patch);
  };
}
