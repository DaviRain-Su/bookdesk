import { expect, test } from "bun:test";
import {
  DEFAULT_READER_FONT_STACK,
  DEFAULT_READER_SETTINGS,
  readerFontFamily,
} from "../src/components/reader/settings";

test("没有选字体时用默认宋体栈", () => {
  expect(readerFontFamily(DEFAULT_READER_SETTINGS)).toBe(DEFAULT_READER_FONT_STACK);
});

test("选中的字体排在最前，宋体兜底", () => {
  const stack = readerFontFamily({ ...DEFAULT_READER_SETTINGS, fontFamily: "Kaiti SC" });
  expect(stack).toBe('"Kaiti SC", "Songti SC", "STSong", serif');
});
