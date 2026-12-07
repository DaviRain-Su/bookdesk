import { expect, test } from "bun:test";
import {
  createWheelTurnController,
  wheelDeltaForEvent,
} from "../src/lib/wheelTurn";

test("accumulates deltas until threshold and turns in the right direction", () => {
  const ctrl = createWheelTurnController({ threshold: 48, cooldownMs: 420, idleResetMs: 160 });

  expect(ctrl.feed(0, 100)).toBeNull();
  expect(ctrl.feed(Number.NaN, 110)).toBeNull();
  expect(ctrl.feed(20, 120)).toBeNull();
  expect(ctrl.feed(20, 130)).toBeNull();
  expect(ctrl.feed(10, 140)).toBe("next");

  // Idle reset after cooldown then reverse direction.
  expect(ctrl.feed(-30, 600)).toBeNull();
  expect(ctrl.feed(-20, 620)).toBe("prev");
});

test("absorbs macOS trackpad inertia after turning while allowing a fresh swipe", () => {
  const ctrl = createWheelTurnController({ threshold: 48, cooldownMs: 420, idleResetMs: 160 });

  // Initial fast trackpad gesture triggers a single page turn.
  expect(ctrl.feed(60, 1000)).toBe("next");

  // Continuous 60Hz decaying inertia tail past cooldown must not trigger a second turn.
  let t = 1016;
  for (let i = 0; i < 40; i += 1) {
    const decaying = Math.max(1, 30 - i * 0.7);
    expect(ctrl.feed(decaying, t)).toBeNull();
    t += 16;
  }

  // A new deliberate strong impulse after cooldown unlocks and turns again.
  expect(ctrl.feed(55, t + 16)).toBe("next");
});

test("supports discrete notched mouse wheel ticks after cooldown", () => {
  const ctrl = createWheelTurnController({ threshold: 48, cooldownMs: 420, idleResetMs: 160 });

  expect(ctrl.feed(100, 1000)).toBe("next");
  // Still inside cooldown: ignored.
  expect(ctrl.feed(100, 1200)).toBeNull();
  expect(ctrl.feed(100, 1360)).toBeNull();
  // After cooldown, discrete mouse tick (dt = 80ms >= 60ms) unlocks and turns.
  expect(ctrl.feed(100, 1440)).toBe("next");
});

test("reverse direction after cooldown or idle pause immediately switches direction", () => {
  const ctrl = createWheelTurnController({ threshold: 48, cooldownMs: 300, idleResetMs: 160 });

  expect(ctrl.feed(60, 1000)).toBe("next");
  // During cooldown, reverse is still suppressed.
  expect(ctrl.feed(-60, 1100)).toBeNull();
  // After idle reset (>= 160ms) and after cooldown, reverse works immediately.
  expect(ctrl.feed(-60, 1320)).toBe("prev");

  // Reversing mid-accumulation discards the opposite partial sum.
  expect(ctrl.feed(30, 2000)).toBeNull();
  expect(ctrl.feed(-30, 2020)).toBeNull();
  expect(ctrl.feed(-20, 2040)).toBe("prev");
});

test("wheelDeltaForEvent ignores pinch-zoom/modifiers and scales deltaMode", () => {
  expect(
    wheelDeltaForEvent({
      deltaX: 0,
      deltaY: 120,
      deltaMode: 0,
      ctrlKey: true,
      metaKey: false,
      altKey: false,
    }),
  ).toBe(0);
  expect(
    wheelDeltaForEvent({
      deltaX: 0,
      deltaY: 120,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: true,
      altKey: false,
    }),
  ).toBe(0);
  expect(
    wheelDeltaForEvent({
      deltaX: 0,
      deltaY: 120,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      altKey: true,
    }),
  ).toBe(0);

  // Horizontal gesture wins when larger in magnitude.
  expect(
    wheelDeltaForEvent({
      deltaX: -45,
      deltaY: 12,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
    }),
  ).toBe(-45);

  // Line mode and page mode scaling.
  expect(
    wheelDeltaForEvent({
      deltaX: 0,
      deltaY: 3,
      deltaMode: 1,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
    }),
  ).toBe(72);
  expect(
    wheelDeltaForEvent({
      deltaX: 0,
      deltaY: -1,
      deltaMode: 2,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
    }),
  ).toBe(-240);
});
