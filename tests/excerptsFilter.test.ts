import { describe, expect, test } from "bun:test";
import { filterHighlights, formatExcerptsMarkdown } from "../src/lib/excerptsFilter";
import type { Highlight } from "../src/types";

const makeHl = (
  id: string,
  bookId: string,
  text: string,
  opts?: { color?: string; comment?: string | null; pageLabel?: string | null },
): Highlight => ({
  id,
  bookId,
  text,
  color: opts?.color ?? "yellow",
  comment: opts?.comment ?? null,
  createdAt: 1,
  location: {
    bookId,
    cfi: null,
    spineIndex: 1,
    href: null,
    pageLabel: opts?.pageLabel ?? null,
    charOffset: null,
  },
});

describe("excerptsFilter", () => {
  const books = new Map([
    ["b1", { title: "置身事内", author: "兰小欢" }],
    ["b2", { title: "三体", author: "刘慈欣" }],
  ]);

  const items: Highlight[] = [
    makeHl("h1", "b1", "事权与财权要匹配", {
      color: "green",
      comment: "地方财政核心逻辑",
      pageLabel: "第一章",
    }),
    makeHl("h2", "b1", "土地财政驱动城市化", {
      color: "yellow",
      comment: null,
      pageLabel: "第二章",
    }),
    makeHl("h3", "b2", "给岁月以文明", {
      color: "blue",
      comment: "名句",
      pageLabel: "尾声",
    }),
  ];

  test("filters by search query across text, comment, chapter, and book title", () => {
    expect(
      filterHighlights(items, books, {
        query: "地方财政",
        bookId: "all",
        color: "all",
        onlyCommented: false,
      }).map((h) => h.id),
    ).toEqual(["h1"]);

    expect(
      filterHighlights(items, books, {
        query: "尾声",
        bookId: "all",
        color: "all",
        onlyCommented: false,
      }).map((h) => h.id),
    ).toEqual(["h3"]);

    expect(
      filterHighlights(items, books, {
        query: "三体",
        bookId: "all",
        color: "all",
        onlyCommented: false,
      }).map((h) => h.id),
    ).toEqual(["h3"]);
  });

  test("filters by book, highlight color, and onlyCommented", () => {
    expect(
      filterHighlights(items, books, {
        query: "",
        bookId: "b1",
        color: "all",
        onlyCommented: true,
      }).map((h) => h.id),
    ).toEqual(["h1"]);

    expect(
      filterHighlights(items, books, {
        query: "",
        bookId: "all",
        color: "blue",
        onlyCommented: false,
      }).map((h) => h.id),
    ).toEqual(["h3"]);
  });

  test("formatExcerptsMarkdown groups by book with chapters, quotes, and comments", () => {
    const md = formatExcerptsMarkdown(items, books);
    expect(md).toContain("## 《置身事内》 — 兰小欢");
    expect(md).toContain("*第一章*");
    expect(md).toContain("> 事权与财权要匹配");
    expect(md).toContain("想法：地方财政核心逻辑");
    expect(md).toContain("## 《三体》 — 刘慈欣");
    expect(md).toContain("> 给岁月以文明");
  });
});
