import { describe, expect, test } from "bun:test";
import type { NavItem } from "epubjs";
import {
  flattenToc,
  hrefKey,
  isEnglishSelection,
  readerThemeCss,
} from "../src/components/reader/readerHelpers";
import { DEFAULT_READER_SETTINGS, themeById } from "../src/components/reader/settings";

describe("readerHelpers", () => {
  test("readerThemeCss applies night ink override, selected font fallback, and vertical media rules", () => {
    const nightSettings = {
      ...DEFAULT_READER_SETTINGS,
      theme: "night" as const,
      fontFamily: "Kaiti SC",
      vertical: true,
    };
    const css = readerThemeCss(nightSettings, themeById("night"));
    expect(css).toContain('"Kaiti SC"');
    expect(css).toContain('"Songti SC"');
    expect(css).toContain("brightness(0.88)");
    expect(css).toContain("max-height: 100%;");
    expect(css).toContain("max-width: calc(100vw - 48px);");

    const paperCss = readerThemeCss(DEFAULT_READER_SETTINGS, themeById("paper"));
    expect(paperCss).not.toContain("brightness(0.88)");
    expect(paperCss).toContain("max-height: calc(100vh - 48px);");
  });

  test("flattenToc flattens nested entries with incremental depth and trims labels", () => {
    const items: NavItem[] = [
      {
        id: "1",
        href: "ch1.xhtml",
        label: "  第一章  ",
        subitems: [
          { id: "1-1", href: "ch1.xhtml#s1", label: "第一节", subitems: [] },
          { id: "1-2", href: "", label: "无链接跳过", subitems: [] },
        ],
      },
      { id: "2", href: "ch2.xhtml", label: "", subitems: [] },
    ];
    expect(flattenToc(items)).toEqual([
      { label: "第一章", href: "ch1.xhtml", depth: 0 },
      { label: "第一节", href: "ch1.xhtml#s1", depth: 1 },
      { label: "未命名章节", href: "ch2.xhtml", depth: 0 },
    ]);
  });

  test("hrefKey strips fragments and normalizes encoded paths", () => {
    expect(hrefKey("Text/Chapter%201.xhtml#sec-2")).toBe("Text/Chapter 1.xhtml");
  });

  test("isEnglishSelection accepts short English words/phrases and rejects Chinese or long text", () => {
    expect(isEnglishSelection("epiphany")).toBe(true);
    expect(isEnglishSelection("out of the blue")).toBe(true);
    expect(isEnglishSelection("don't panic")).toBe(true);
    expect(isEnglishSelection("中文段落")).toBe(false);
    expect(isEnglishSelection("12345")).toBe(false);
    expect(isEnglishSelection("one two three four five six")).toBe(false);
    expect(isEnglishSelection("a".repeat(49))).toBe(false);
  });
});
