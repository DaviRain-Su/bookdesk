import { describe, expect, test } from "bun:test";
import type { BookProgress } from "../src/mygo";
import { coverSrc, fallbackCoverTone, groupByNamedBucket } from "../src/lib/library";
import {
  bookReadingStatus,
  COLLECTION_ALL,
  COLLECTION_UNGROUPED,
  continueReadingBooks,
  filterAndSortBooks,
  libraryStats,
} from "../src/lib/libraryFilter";

const makeBook = (
  id: string,
  title: string,
  author: string | null,
  importedAt: number,
  collection: string | null = null,
) => ({
  id,
  title,
  author,
  importedAt,
  collection,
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
    makeBook("a", "三体", "刘慈欣", 100, "科幻"),
    makeBook("b", "活着", "余华", 300, "文学"),
    makeBook("c", "Dune", "Frank Herbert", 200, "科幻"),
    makeBook("d", "置身事内", "兰小欢", 400, null),
  ];

  const progressMap: Record<string, BookProgress> = {
    a: makeProgress("a", 0.45, 5000),
    b: makeProgress("b", 0.99, 2000),
    d: makeProgress("d", 0.12, 8000),
  };

  test("bookReadingStatus classifies unread, reading, and finished accurately", () => {
    expect(bookReadingStatus(undefined)).toBe("unread");
    expect(bookReadingStatus(makeProgress("x", 0, 1))).toBe("unread");
    expect(bookReadingStatus(makeProgress("x", 0.5, 1))).toBe("reading");
    expect(bookReadingStatus(makeProgress("x", 0.98, 1))).toBe("finished");
  });

  test("filters by query across title, author, and collection case-insensitively", () => {
    expect(
      filterAndSortBooks(books, progressMap, { query: "frank", sort: "imported", status: "all" }).map((b) => b.id),
    ).toEqual(["c"]);
    expect(
      filterAndSortBooks(books, progressMap, { query: "活着", sort: "imported", status: "all" }).map((b) => b.id),
    ).toEqual(["b"]);
    expect(
      filterAndSortBooks(books, progressMap, { query: "科幻", sort: "imported", status: "all" }).map((b) => b.id),
    ).toEqual(["c", "a"]);
  });

  test("filters by reading status", () => {
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "imported", status: "reading" }).map((b) => b.id),
    ).toEqual(["d", "a"]);
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "imported", status: "finished" }).map((b) => b.id),
    ).toEqual(["b"]);
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "imported", status: "unread" }).map((b) => b.id),
    ).toEqual(["c"]);
  });

  test("filters by collection including all and ungrouped", () => {
    expect(
      filterAndSortBooks(books, progressMap, {
        query: "",
        sort: "imported",
        status: "all",
        collection: COLLECTION_ALL,
      }).map((b) => b.id),
    ).toEqual(["d", "b", "c", "a"]);
    expect(
      filterAndSortBooks(books, progressMap, {
        query: "",
        sort: "imported",
        status: "all",
        collection: "科幻",
      }).map((b) => b.id),
    ).toEqual(["c", "a"]);
    expect(
      filterAndSortBooks(books, progressMap, {
        query: "",
        sort: "imported",
        status: "all",
        collection: COLLECTION_UNGROUPED,
      }).map((b) => b.id),
    ).toEqual(["d"]);
  });

  test("sorts by recent reading, imported time, title, and progress", () => {
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "recent", status: "all" }).map((b) => b.id),
    ).toEqual(["d", "a", "b", "c"]);
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "imported", status: "all" }).map((b) => b.id),
    ).toEqual(["d", "b", "c", "a"]);
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "title", status: "all" }).map((b) => b.id),
    ).toEqual(["b", "a", "d", "c"]);
    expect(
      filterAndSortBooks(books, progressMap, { query: "", sort: "progress", status: "all" }).map((b) => b.id),
    ).toEqual(["b", "a", "d", "c"]);
  });

  test("continueReadingBooks returns reading books ordered by most recently updated", () => {
    expect(continueReadingBooks(books, progressMap).map((b) => b.id)).toEqual(["d", "a"]);
    expect(continueReadingBooks(books, progressMap, 1).map((b) => b.id)).toEqual(["d"]);
  });

  test("libraryStats summarizes total, reading, unread, and finished counts", () => {
    expect(libraryStats(books, progressMap)).toEqual({
      total: 4,
      reading: 2,
      unread: 1,
      finished: 1,
    });
  });

  test("groupByNamedBucket sorts named groups by Chinese locale and puts ungrouped last", () => {
    const groups = groupByNamedBucket(books, (b) => b.collection);
    expect(groups.map((g) => g.name)).toEqual(["科幻", "文学", ""]);
    expect(groups[0]?.items.map((b) => b.id)).toEqual(["a", "c"]);
    expect(groups[2]?.items.map((b) => b.id)).toEqual(["d"]);
  });

  test("fallbackCoverTone returns deterministic palette for the same title", () => {
    const first = fallbackCoverTone("三体");
    const second = fallbackCoverTone("三体");
    expect(first).toEqual(second);
    expect(first.bg).toBeTruthy();
    expect(first.ink).toBeTruthy();
  });

  test("coverSrc appends coverRelPath query param for cache busting on cover change", () => {
    expect(
      coverSrc({
        id: "b1",
        title: "三体",
        author: null,
        coverRelPath: null,
        collection: null,
      }),
    ).toBeNull();
    const url = coverSrc({
      id: "b1",
      title: "三体",
      author: null,
      coverRelPath: "books/b1/cover-123.png",
      collection: null,
    });
    expect(url).toBe("books://localhost/cover/b1?v=books%2Fb1%2Fcover-123.png");
  });
});
