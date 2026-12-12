import type { BookProgress } from "../mygo";

export type LibrarySort = "recent" | "imported" | "title" | "progress";
export type LibraryStatusFilter = "all" | "reading" | "unread" | "finished";
export type BookReadingStatus = "reading" | "unread" | "finished";

export const COLLECTION_ALL = "__all__";
export const COLLECTION_UNGROUPED = "__ungrouped__";

export interface FilterableBook {
  id: string;
  title: string;
  author: string | null;
  collection?: string | null;
  importedAt?: number;
}

export interface LibraryStats {
  total: number;
  reading: number;
  unread: number;
  finished: number;
}

export function bookReadingStatus(progress?: BookProgress | null): BookReadingStatus {
  if (!progress || progress.percent <= 0) return "unread";
  if (progress.percent >= 0.98) return "finished";
  return "reading";
}

export function libraryStats<T extends FilterableBook>(
  books: T[],
  progressByBook: Record<string, BookProgress | undefined>,
): LibraryStats {
  let reading = 0;
  let unread = 0;
  let finished = 0;
  for (const book of books) {
    const status = bookReadingStatus(progressByBook[book.id]);
    if (status === "reading") reading += 1;
    else if (status === "finished") finished += 1;
    else unread += 1;
  }
  return { total: books.length, reading, unread, finished };
}

/** 选出最近在读的书籍（未读完且有阅读进度），按最近阅读时间降序。 */
export function continueReadingBooks<T extends FilterableBook>(
  books: T[],
  progressByBook: Record<string, BookProgress | undefined>,
  limit = 4,
): T[] {
  return books
    .filter((book) => bookReadingStatus(progressByBook[book.id]) === "reading")
    .sort((a, b) => {
      const ua = progressByBook[a.id]?.updatedAt ?? 0;
      const ub = progressByBook[b.id]?.updatedAt ?? 0;
      if (ua !== ub) return ub - ua;
      const pa = progressByBook[a.id]?.percent ?? 0;
      const pb = progressByBook[b.id]?.percent ?? 0;
      if (pa !== pb) return pb - pa;
      return a.title.localeCompare(b.title, "zh-Hans-CN");
    })
    .slice(0, limit);
}

export function filterAndSortBooks<T extends FilterableBook>(
  books: T[],
  progressByBook: Record<string, BookProgress | undefined>,
  opts: {
    query: string;
    sort: LibrarySort;
    status: LibraryStatusFilter;
    collection?: string;
  },
): T[] {
  const needle = opts.query.trim().toLowerCase();
  const col = opts.collection ?? COLLECTION_ALL;
  const filtered = books.filter((book) => {
    if (col !== COLLECTION_ALL) {
      const bookCol = (book.collection ?? "").trim();
      if (col === COLLECTION_UNGROUPED) {
        if (bookCol !== "") return false;
      } else if (bookCol !== col) {
        return false;
      }
    }
    if (needle) {
      const hayTitle = book.title.toLowerCase();
      const hayAuthor = (book.author ?? "").toLowerCase();
      const hayCollection = (book.collection ?? "").toLowerCase();
      if (
        !hayTitle.includes(needle) &&
        !hayAuthor.includes(needle) &&
        !hayCollection.includes(needle)
      ) {
        return false;
      }
    }
    if (opts.status !== "all") {
      const st = bookReadingStatus(progressByBook[book.id]);
      if (st !== opts.status) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    if (opts.sort === "title") {
      return a.title.localeCompare(b.title, "zh-Hans-CN");
    }
    if (opts.sort === "imported") {
      const diff = (b.importedAt ?? 0) - (a.importedAt ?? 0);
      if (diff !== 0) return diff;
      return a.title.localeCompare(b.title, "zh-Hans-CN");
    }
    if (opts.sort === "progress") {
      const pa = progressByBook[a.id]?.percent ?? 0;
      const pb = progressByBook[b.id]?.percent ?? 0;
      if (pa !== pb) return pb - pa;
      const ua = progressByBook[a.id]?.updatedAt ?? 0;
      const ub = progressByBook[b.id]?.updatedAt ?? 0;
      if (ua !== ub) return ub - ua;
      return a.title.localeCompare(b.title, "zh-Hans-CN");
    }
    // recent：最近阅读优先，没有阅读记录的退回到导入时间降序。
    const ua = progressByBook[a.id]?.updatedAt ?? 0;
    const ub = progressByBook[b.id]?.updatedAt ?? 0;
    if (ua !== ub) return ub - ua;
    const impDiff = (b.importedAt ?? 0) - (a.importedAt ?? 0);
    if (impDiff !== 0) return impDiff;
    return a.title.localeCompare(b.title, "zh-Hans-CN");
  });
  return sorted;
}
