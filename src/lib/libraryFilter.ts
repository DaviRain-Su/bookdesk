import type { BookProgress } from "../mygo";

export type LibrarySort = "recent" | "imported" | "title";
export type LibraryStatusFilter = "all" | "reading" | "unread" | "finished";
export type BookReadingStatus = "reading" | "unread" | "finished";

export interface FilterableBook {
  id: string;
  title: string;
  author: string | null;
  importedAt?: number;
}

export function bookReadingStatus(progress?: BookProgress | null): BookReadingStatus {
  if (!progress || progress.percent <= 0) return "unread";
  if (progress.percent >= 0.98) return "finished";
  return "reading";
}

export function filterAndSortBooks<T extends FilterableBook>(
  books: T[],
  progressByBook: Record<string, BookProgress | undefined>,
  opts: {
    query: string;
    sort: LibrarySort;
    status: LibraryStatusFilter;
  },
): T[] {
  const needle = opts.query.trim().toLowerCase();
  const filtered = books.filter((book) => {
    if (needle) {
      const hayTitle = book.title.toLowerCase();
      const hayAuthor = (book.author ?? "").toLowerCase();
      if (!hayTitle.includes(needle) && !hayAuthor.includes(needle)) {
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
