export interface LibraryBook {
  id: string;
  title: string;
  author: string | null;
  coverRelPath: string | null;
  collection: string | null;
  importedAt?: number;
}

export interface NamedGroup<T> {
  name: string;
  items: T[];
}

export interface CoverTone {
  bg: string;
  accent: string;
  ink: string;
  border: string;
}

export type LibraryLayout = "grid" | "list";

const DEFAULT_COVER_TONE: CoverTone = {
  bg: "#e7efe9",
  accent: "#2f6b52",
  ink: "#22392e",
  border: "#cfdfd4",
};

const COVER_TONES: readonly CoverTone[] = [
  DEFAULT_COVER_TONE,
  { bg: "#f1ebe0", accent: "#8c5c34", ink: "#3c2b1e", border: "#e2d6c3" },
  { bg: "#e8edf2", accent: "#3f5d78", ink: "#223241", border: "#d3dde7" },
  { bg: "#efe8e6", accent: "#8b4b43", ink: "#3c2320", border: "#e0d2ce" },
  { bg: "#ecefe6", accent: "#566a3c", ink: "#2c361f", border: "#dae1cf" },
  { bg: "#ebeae6", accent: "#5f5b50", ink: "#2b2924", border: "#dad7ce" },
];

const LIBRARY_LAYOUT_KEY = "bookdesk.library.layout";

export function coverSrc(book: LibraryBook): string | null {
  if (!book.coverRelPath) return null;
  return `books://localhost/cover/${book.id}?v=${encodeURIComponent(book.coverRelPath)}`;
}

export function imageSrc(name: string): string {
  return `books://localhost/image/${name}`;
}

/** 根据书名稳定分配一套克制的纸书配色，避免无封面书单调撞色。 */
export function fallbackCoverTone(title: string): CoverTone {
  let hash = 0;
  for (let i = 0; i < title.length; i += 1) {
    hash = (hash * 31 + title.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % COVER_TONES.length;
  return COVER_TONES[index] ?? DEFAULT_COVER_TONE;
}

/** 按收藏/文件夹名分组；未分组（空串）排最后，其余按中文序排列。 */
export function groupByNamedBucket<T>(
  items: T[],
  nameOf: (item: T) => string | null | undefined,
): NamedGroup<T>[] {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const name = (nameOf(item) ?? "").trim();
    const list = map.get(name);
    if (list) list.push(item);
    else map.set(name, [item]);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => {
      if (a === "") return 1;
      if (b === "") return -1;
      return a.localeCompare(b, "zh-Hans-CN");
    })
    .map(([name, list]) => ({ name, items: list }));
}

export function loadLibraryLayout(): LibraryLayout {
  try {
    return window.localStorage.getItem(LIBRARY_LAYOUT_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

export function saveLibraryLayout(layout: LibraryLayout): void {
  try {
    window.localStorage.setItem(LIBRARY_LAYOUT_KEY, layout);
  } catch {
    /* 隐私模式或测试环境无 localStorage 时忽略 */
  }
}
