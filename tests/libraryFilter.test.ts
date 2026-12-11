import { describe, expect, test } from "bun:test";
import type { BookProgress } from "../src/mygo";
import { bookReadingStatus, filterAndSortBooks } from "../src/lib/libraryFilter";

const makeBook = (id: string, title: string, author: string | null, importedAt: number) => ({
  id,
  title,
  author,
  importedAt,
});

const makeProgress = (bookId: string, percent: number, updatedAt: number): BookProgress => ({
  bookId,
  cfi: `cfi-${bookId}`,
  spineIndex: 0,
  percent,
  chapter: "",
  updatedAt,
});

describe("libraryFilter", () => {
  const books = [
    makeBook("a", "三体", "刘慈欣", 100),
    makeBook("b", "活着", "余华", 300),
    makeBook("c", "Dune", "Frank Herbert", 200),
  ];

  const progressMap: Record<string, BookProgress> = {
    a: makeProgress("a", 0.45, 5000),
    b: makeProgress("b", 0.99, 2000),
  };

  test("bookReadingStatus classifies unread, reading, and finished accurately", () => {
    expect(bookReadingStatus(undefined)).toBe("unread");
    expect(bookReadingStatus(makeProgress("x", 0, 1))).toBe("unread");
    expect(bookReadingStatus(makeProgress("x", 0.5, 1))).toBe("reading");
    expect(bookReadingStatus(makeProgress("x", 0.98, 1))).toBe("finished");
  });

  test("filters by query across title and author case-insensitively", () => {
    expect(
      filterAndSortBooks(books, progressMap, { query: "frank", sort: "imported", status: "all" }).map((b) => b.id),
    ).toEqual(["c"]);
    expect(
      filterAndSortBooks(books, progressMap, { query: "活着", sort: "imported", status: "all" }).map((b) => b.id),
    ).toEqual(["b"]);
  });

  test("filters by reading status", () => {
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "imported", status: "reading" }).map((b) => b.id),
    ).toEqual(["a"]);
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "imported", status: "finished" }).map((b) => b.id),
    ).toEqual(["b"]);
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "imported", status: "unread" }).map((b) => b.id),
    ).toEqual(["c"]);
  });

  test("sorts by recent reading, imported time, and title", () => {
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "recent", status: "all" }).map((b) => b.id),
    ).toEqual(["a", "b", "c"]);
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "imported", status: "all" }).map((b) => b.id),
    ).toEqual(["b", "c", "a"]);
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "title", status: "all" }).map((b) => b.id),
    ).toEqual(["b", "a", "c"]);
  });
});
