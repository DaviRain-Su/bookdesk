import { expect, test } from "bun:test";
import { pageTurnForKey, shouldForwardAppKey } from "../src/lib/pageKeys";

const key = (value: string, options: Partial<KeyboardEvent> = {}) =>
  ({ key: value, ...options }) as KeyboardEvent;

test("standard page keys and shifted space", () => {
  for (const value of ["ArrowRight", "PageDown", " ", "Spacebar"]) {
    expect(pageTurnForKey(key(value))).toBe("next");
  }
  for (const value of ["ArrowLeft", "PageUp"]) {
    expect(pageTurnForKey(key(value))).toBe("prev");
  }
  expect(pageTurnForKey(key(" ", { shiftKey: true }))).toBe("prev");
});

test("modifiers, composition and consumed keys keep their existing behavior", () => {
  for (const options of [
    { metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true },
    { isComposing: true }, { defaultPrevented: true },
  ]) {
    expect(pageTurnForKey(key("ArrowRight", options))).toBeNull();
  }
  expect(pageTurnForKey(key("Enter"))).toBeNull();
});

test("app escape and reader shortcuts forward out of EPUB iframe", () => {
  expect(shouldForwardAppKey(key("Escape"))).toBe(true);
  expect(shouldForwardAppKey(key("f", { metaKey: true }))).toBe(true);
  expect(shouldForwardAppKey(key("F", { ctrlKey: true }))).toBe(true);
  expect(shouldForwardAppKey(key("k", { metaKey: true }))).toBe(true);
  expect(shouldForwardAppKey(key("K", { ctrlKey: true }))).toBe(true);
  expect(shouldForwardAppKey(key("d", { metaKey: true, shiftKey: true }))).toBe(true);
  expect(shouldForwardAppKey(key("r", { ctrlKey: true, shiftKey: true }))).toBe(true);
  expect(shouldForwardAppKey(key("f", { metaKey: true, shiftKey: true }))).toBe(true);

  for (const options of [
    { metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true },
    { isComposing: true }, { defaultPrevented: true },
  ]) {
    expect(shouldForwardAppKey(key("Escape", options))).toBe(false);
  }
  expect(shouldForwardAppKey(key("c", { metaKey: true }))).toBe(false);
  expect(shouldForwardAppKey(key("f", { metaKey: true, altKey: true }))).toBe(false);
  expect(shouldForwardAppKey(key("ArrowRight"))).toBe(false);
});
