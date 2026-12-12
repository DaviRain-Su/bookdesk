import type { Highlight } from "../types";

export interface ExcerptsFilterOptions {
  query: string;
  bookId: string;
  color: string;
  onlyCommented: boolean;
}

export interface BookMetaLike {
  title: string;
  author?: string | null;
}

export function filterHighlights(
  items: Highlight[],
  booksById: Map<string, BookMetaLike>,
  opts: ExcerptsFilterOptions,
): Highlight[] {
  const needle = opts.query.trim().toLowerCase();
  return items.filter((item) => {
    if (opts.onlyCommented && !(item.comment ?? "").trim()) return false;
    if (opts.bookId && opts.bookId !== "all" && item.bookId !== opts.bookId) return false;
    if (opts.color && opts.color !== "all" && (item.color || "yellow") !== opts.color) {
      return false;
    }
    if (needle) {
      const bookTitle = (booksById.get(item.bookId)?.title ?? "").toLowerCase();
      const text = item.text.toLowerCase();
      const comment = (item.comment ?? "").toLowerCase();
      const chapter = (item.location.pageLabel ?? "").toLowerCase();
      if (
        !text.includes(needle) &&
        !comment.includes(needle) &&
        !chapter.includes(needle) &&
        !bookTitle.includes(needle)
      ) {
        return false;
      }
    }
    return true;
  });
}

function quoteLines(text: string): string {
  return text
    .trim()
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

/** 将筛选后的摘录按书籍分组生成干净的 Markdown，便于粘贴到 Obsidian / Notion 等笔记工具。 */
export function formatExcerptsMarkdown(
  items: Highlight[],
  booksById: Map<string, BookMetaLike>,
): string {
  const groups = new Map<string, { title: string; author: string | null; list: Highlight[] }>();
  for (const item of items) {
    let group = groups.get(item.bookId);
    if (!group) {
      const book = booksById.get(item.bookId);
      group = {
        title: book?.title ?? "未知书籍",
        author: book?.author ?? null,
        list: [],
      };
      groups.set(item.bookId, group);
    }
    group.list.push(item);
  }

  const sections: string[] = [];
  for (const group of groups.values()) {
    const heading = group.author ? `## 《${group.title}》 — ${group.author}` : `## 《${group.title}》`;
    const entries = group.list.map((item) => {
      const parts: string[] = [];
      if (item.location.pageLabel?.trim()) {
        parts.push(`*${item.location.pageLabel.trim()}*`);
      }
      parts.push(quoteLines(item.text));
      if (item.comment?.trim()) {
        parts.push(`想法：${item.comment.trim()}`);
      }
      return parts.join("\n\n");
    });
    sections.push(`${heading}\n\n${entries.join("\n\n---\n\n")}`);
  }
  return sections.join("\n\n");
}
