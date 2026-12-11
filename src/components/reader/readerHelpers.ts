import type { Book as EpubBook, NavItem } from "epubjs";
import type { BookLocation, ReadingSettings } from "../../mygo";
import type { RevealTarget } from "../../lib/reveal";
import { normalizeHrefPath, readerFontFamily, type ReaderTheme } from "./settings";

export interface TocEntry {
  label: string;
  href: string;
  depth: number;
}

export interface ReaderSelection {
  cfiRange: string;
  text: string;
  x: number;
  y: number;
  flip: boolean;
  existingId?: string;
}

/** CommentDraft 是正在编辑的一条划线评论；位置沿用划选浮层的坐标。 */
export interface CommentDraft {
  highlightId: string;
  text: string;
  x: number;
  y: number;
  flip: boolean;
}

export interface ReaderHover {
  word: string;
  sentence: string;
  x: number;
  y: number;
  flip: boolean;
}

/** 贴着选区的解释 / 问 AI 气泡。翻译仍走侧栏。 */
export interface ExplainSession {
  bookId: string;
  bookTitle: string;
  mode: "ask" | "explain";
  selection: string;
  cfiRange: string;
  existingId?: string;
  x: number;
  y: number;
  flip: boolean;
  source: string;
  location: BookLocation;
}

export interface ReaderProgress {
  bookId: string;
  cfi: string;
  spineIndex: number;
  percent: number;
  chapter: string;
  /** 书卡为同步全屏位置而被动跳转；主动翻页时不带这个标记。 */
  fromCardSync?: boolean;
}

export type ReaderAction =
  | "highlight"
  | "recolor"
  | "card"
  | "share"
  | "remove"
  | "character"
  | "lookup"
  | "ask"
  | "explain"
  | "translate"
  | "comment";

export interface UseEpubReaderOptions {
  bookId: string;
  title: string;
  initialCfi?: string | null;
  initialSpineIndex?: number;
  initialPercent?: number;
  initialReveal?: RevealTarget | null;
  /** 只有全屏阅读传；书卡不传，保持原来的紧凑样式。 */
  settings?: ReadingSettings;
  /** 全屏阅读里创建人物后可以直接开始对话；书卡保持原来的行为。 */
  mode?: "card" | "reader";
  onProgress?: (progress: ReaderProgress) => void;
  onReady?: () => void;
}

export interface ReaderPageState {
  index: number;
  total: number;
  percent: number;
  /** 当前章内的起止页码与本章总页数（由 epub.js relocated 提供）。 */
  chapterPage: number;
  chapterEndPage: number;
  chapterTotal: number;
  atStart: boolean;
  atEnd: boolean;
}

export interface SpineChapterInfo {
  index: number;
  href: string;
  label: string;
}

export interface EpubReader {
  status: "loading" | "ready" | "error";
  error: string;
  retry: () => void;
  toc: TocEntry[];
  chapter: string;
  currentHref: string;
  currentCfi: string;
  spineChapters: SpineChapterInfo[];
  page: ReaderPageState;
  selection: ReaderSelection | null;
  hover: ReaderHover | null;
  explain: ExplainSession | null;
  closeExplain: () => void;
  saveExplain: (answer: string) => Promise<boolean>;
  comment: CommentDraft | null;
  turn: (dir: "prev" | "next") => void;
  jumpTo: (href: string) => void;
  jumpToIndex: (index: number) => void;
  reveal: (target: RevealTarget) => void;
  runAction: (action: ReaderAction, arg?: string) => void;
  dismissSelection: () => void;
  dismissHover: () => void;
  saveComment: (highlightId: string, text: string) => void;
  dismissComment: () => void;
}

export const THEME_STYLE_ID = "epubjs-inserted-css-default";

/** 全屏阅读的主题样式；用 registerCss 整体替换，反复改字号也不会越堆越多。 */
export function readerThemeCss(settings: ReadingSettings, theme: ReaderTheme): string {
  // 夜间模式把书自带的深色字也压成浅色，否则黑字会消失在黑底上；图片适度压暗免得刺眼。
  const forceInk =
    settings.theme === "night"
      ? `html body p, html body div, html body span, html body li,
         html body blockquote, html body td, html body th,
         html body h1, html body h2, html body h3, html body h4,
         html body h5, html body h6, html body em, html body strong,
         html body b, html body i, html body small, html body figcaption {
           color: ${theme.ink} !important;
         }
         img {
           filter: brightness(0.88) contrast(1.04);
         }`
      : "";
  // 按排版轴分别约束图片与 SVG 尺寸，防止横排里的高图或竖排里的宽图跨页裁断。
  const mediaRules = settings.vertical
    ? `img {
  max-height: 100%;
  max-width: calc(100vw - 48px);
  width: auto;
  object-fit: contain;
}
svg {
  max-height: 100%;
  max-width: calc(100vw - 48px);
}`
    : `img {
  max-width: 100%;
  max-height: calc(100vh - 48px);
  height: auto;
  object-fit: contain;
}
svg {
  max-width: 100%;
  max-height: calc(100vh - 48px);
}`;
  return `
html, body {
  background: ${theme.bg} !important;
  color: ${theme.ink} !important;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
body {
  font-family: ${readerFontFamily(settings)} !important;
  font-size: ${settings.fontSize}px !important;
  line-height: ${settings.lineHeight} !important;
  margin: 0;
}
p {
  margin: 0;
  margin-block-end: 0.9em;
  text-indent: 2em;
}
h1, h2, h3, h4 {
  font-weight: 600;
  line-height: 1.45;
  break-after: avoid;
  page-break-after: avoid;
}
blockquote {
  margin-block: 1em;
  margin-inline: 1.2em 0.6em;
  padding-inline-start: 0.9em;
  border-inline-start: 2px solid ${theme.muted};
  opacity: 0.92;
}
blockquote p {
  text-indent: 0;
}
hr {
  border: 0;
  border-block-start: 1px solid ${theme.muted};
  opacity: 0.35;
  margin-block: 1.4em;
}
pre, code {
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
}
pre {
  max-width: 100%;
  overflow-x: auto;
}
::selection {
  background: ${theme.selection};
}
.rc-highlight {
  cursor: pointer;
}
a {
  color: ${theme.link} !important;
}
${mediaRules}
${forceInk}
`;
}

function locateText(nodes: Text[], index: number): { node: Text; offset: number } | null {
  let acc = 0;
  for (const node of nodes) {
    const len = node.data.length;
    if (index <= acc + len) return { node, offset: index - acc };
    acc += len;
  }
  return null;
}

/** 在渲染后的章节里找到第 occurrence 次出现的 query，返回 DOM Range。 */
export function findOccurrenceRange(doc: Document, query: string, occurrence: number): Range | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let full = "";
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.data) continue;
    nodes.push(node);
    full += node.data;
  }
  const haystack = full.toLowerCase();
  const matches: number[] = [];
  let from = 0;
  while (matches.length <= occurrence) {
    const found = haystack.indexOf(needle, from);
    if (found < 0) break;
    matches.push(found);
    from = found + Math.max(1, needle.length);
  }
  const index = matches[Math.min(occurrence, matches.length - 1)];
  if (index === undefined) return null;
  const start = locateText(nodes, index);
  const end = locateText(nodes, index + needle.length);
  if (!start || !end) return null;
  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

export function flattenToc(items: NavItem[] | undefined, depth = 0): TocEntry[] {
  if (!items) return [];
  const out: TocEntry[] = [];
  for (const item of items) {
    const href = String(item.href ?? "");
    if (href) {
      out.push({ label: (item.label || "未命名章节").trim(), href, depth });
    }
    if (item.subitems?.length) {
      out.push(...flattenToc(item.subitems, depth + 1));
    }
  }
  return out;
}

export function hrefKey(href: string): string {
  return normalizeHrefPath(href);
}

export function bookSize(book: EpubBook): number {
  const spine = book.spine as unknown as { length?: number; spineItems?: unknown[] };
  return spine.length ?? spine.spineItems?.length ?? 0;
}

/** 划选的是不是英文单词或短语：决定要不要显示「查词」。 */
export function isEnglishSelection(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || t.length > 48) return false;
  return /^[A-Za-z][A-Za-z'’\-]*(?: [A-Za-z][A-Za-z'’\-]*){0,4}$/.test(t);
}

/** 取选区所在段落，作为查词的语境。 */
export function sentenceAround(range: Range): string {
  let el: Element | null = range.startContainer.parentElement;
  while (el && !/^(P|LI|BLOCKQUOTE|DIV|TD|TH|H1|H2|H3|H4|H5|H6)$/.test(el.tagName)) {
    el = el.parentElement;
  }
  const text = (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  return text.slice(0, 600);
}
