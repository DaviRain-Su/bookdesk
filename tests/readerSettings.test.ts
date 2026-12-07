import { expect, test } from "bun:test";
import {
  DEFAULT_READER_SETTINGS,
  FULL_COLUMN_WIDTH,
  activeColumnWidthOption,
  hrefMatches,
  isFullColumnWidth,
  normalizeHrefPath,
  resolveReaderPageWidth,
} from "../src/components/reader/settings";

test("default column width is 960 and full-width detection triggers at >= 1600", () => {
  expect(DEFAULT_READER_SETTINGS.columnWidth).toBe(960);
  expect(isFullColumnWidth(1200)).toBe(false);
  expect(isFullColumnWidth(FULL_COLUMN_WIDTH)).toBe(true);
  expect(isFullColumnWidth(1800)).toBe(true);
});

test("activeColumnWidthOption maps both new presets and legacy stored widths", () => {
  // Exact new presets
  expect(activeColumnWidthOption(760)).toBe(760);
  expect(activeColumnWidthOption(960)).toBe(960);
  expect(activeColumnWidthOption(1200)).toBe(1200);
  expect(activeColumnWidthOption(1600)).toBe(1600);

  // Legacy values (620 / 780 / 940) map cleanly to nearest tier
  expect(activeColumnWidthOption(620)).toBe(760);
  expect(activeColumnWidthOption(780)).toBe(760);
  expect(activeColumnWidthOption(940)).toBe(960);
  expect(activeColumnWidthOption(1100)).toBe(1200);
});

test("resolveReaderPageWidth handles single-page, dual-page spread, and full-width", () => {
  expect(resolveReaderPageWidth(960, false)).toBe("min(960px, 100%)");
  expect(resolveReaderPageWidth(760, false)).toBe("min(760px, 100%)");
  expect(resolveReaderPageWidth(960, true)).toBe("min(1392px, 100%)");
  expect(resolveReaderPageWidth(1200, true)).toBe("min(1740px, 100%)");
  expect(resolveReaderPageWidth(FULL_COLUMN_WIDTH, false)).toBe("100%");
  expect(resolveReaderPageWidth(FULL_COLUMN_WIDTH, true)).toBe("100%");
});

test("normalizeHrefPath and hrefMatches handle fragments, encoding, and directory boundaries", () => {
  expect(normalizeHrefPath("./Text/ch1.xhtml#sec-2")).toBe("Text/ch1.xhtml");
  expect(normalizeHrefPath("OEBPS/%E7%AC%AC%E4%B8%80%E7%AB%A0.xhtml#top")).toBe(
    "OEBPS/第一章.xhtml",
  );
  // Malformed URI encoding falls back gracefully without throwing
  expect(normalizeHrefPath("./Text/%E0%A4%A.xhtml#a")).toBe("Text/%E0%A4%A.xhtml");

  expect(hrefMatches("OEBPS/Text/ch1.xhtml", "Text/ch1.xhtml#p1")).toBe(true);
  expect(hrefMatches("Text/ch1.xhtml", "OEBPS/Text/ch1.xhtml")).toBe(true);
  expect(hrefMatches("ch1.xhtml", "ch1.xhtml")).toBe(true);

  // Prefix collisions without directory boundary must NOT match
  expect(hrefMatches("OEBPS/ch1.xhtml", "1.xhtml")).toBe(false);
  expect(hrefMatches("OEBPS/1ch1.xhtml", "ch1.xhtml")).toBe(false);
  expect(hrefMatches("", "ch1.xhtml")).toBe(false);
});
