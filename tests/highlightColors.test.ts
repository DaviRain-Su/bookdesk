import { expect, test } from "bun:test";
import {
  HIGHLIGHT_COLORS,
  highlightFill,
  highlightPaintStyles,
  searchHighlightPaintStyles,
} from "../src/components/reader/highlightColors";

test("night and light fills differ for every color and stay distinct within a theme", () => {
  const ids = HIGHLIGHT_COLORS.map((color) => color.id);
  const light = ids.map((id) => highlightFill(id, false));
  const night = ids.map((id) => highlightFill(id, true));
  expect(new Set(light).size).toBe(ids.length);
  expect(new Set(night).size).toBe(ids.length);
  // 同一种颜色的两套填充必须不同：夜间不能沿用浅色（在黑底上会看不清）。
  for (let i = 0; i < ids.length; i += 1) {
    expect(night[i]).not.toBe(light[i]);
  }
});

test("light theme paints rely on multiply with low opacity so text survives blend loss", () => {
  for (const color of HIGHLIGHT_COLORS) {
    const paint = highlightPaintStyles(color.id, false);
    expect(paint["mix-blend-mode"]).toBe("multiply");
    expect(Number(paint["fill-opacity"])).toBeLessThanOrEqual(0.3);
  }
});

test("night theme paints drop multiply and use dark fills with normal blending", () => {
  for (const color of HIGHLIGHT_COLORS) {
    const paint = highlightPaintStyles(color.id, true);
    expect(paint["mix-blend-mode"]).toBeUndefined();
    expect(paint.fill).toBe(highlightFill(color.id, true));
    // 夜间覆盖层不能太重，浅色文字仍要可读。
    expect(Number(paint["fill-opacity"])).toBeLessThanOrEqual(0.6);
  }
});

test("search highlight follows the same theme split", () => {
  const light = searchHighlightPaintStyles(false);
  const night = searchHighlightPaintStyles(true);
  expect(light["mix-blend-mode"]).toBe("multiply");
  expect(night["mix-blend-mode"]).toBeUndefined();
  expect(night.fill).not.toBe(light.fill);
});

test("unknown color ids fall back to yellow for both themes", () => {
  expect(highlightFill("does-not-exist", false)).toBe(highlightFill("yellow", false));
  expect(highlightFill("does-not-exist", true)).toBe(highlightFill("yellow", true));
});
