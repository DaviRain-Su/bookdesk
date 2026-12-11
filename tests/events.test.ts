import { describe, expect, test } from "bun:test";
import { emitBookdesk, onBookdesk } from "../src/lib/events";

// Bun 测试环境默认没有 DOM window；挂一个轻量 EventTarget 桩即可测试事件收发与原生兼容。
if (typeof globalThis.window === "undefined") {
  const target = new EventTarget();
  (globalThis as unknown as { window: Window }).window = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  } as unknown as Window;
}

describe("bookdesk typed event bus", () => {
  test("dispatches and receives typed payloads and void events", () => {
    const received: Array<{ message: string; kind?: string }> = [];
    let fitCount = 0;

    const offToast = onBookdesk("bookdesk:toast", (detail) => {
      received.push(detail);
    });
    const offFit = onBookdesk("bookdesk:fit-view", () => {
      fitCount += 1;
    });

    emitBookdesk("bookdesk:toast", { message: "已保存", kind: "info" });
    emitBookdesk("bookdesk:fit-view");

    expect(received).toEqual([{ message: "已保存", kind: "info" }]);
    expect(fitCount).toBe(1);

    offToast();
    offFit();
    emitBookdesk("bookdesk:toast", { message: "不应收到" });
    emitBookdesk("bookdesk:fit-view");
    expect(received.length).toBe(1);
    expect(fitCount).toBe(1);
  });

  test("stays interoperable with raw window CustomEvent used by browser regressions", () => {
    let seen = "";
    const off = onBookdesk("bookdesk:open-reader", (detail) => {
      seen = detail.bookId;
    });

    window.dispatchEvent(
      new CustomEvent("bookdesk:open-reader", { detail: { bookId: "book-raw" } }),
    );
    expect(seen).toBe("book-raw");
    off();

    let rawHeard = "";
    const rawListener = (event: Event) => {
      rawHeard = (event as CustomEvent<{ id: string }>).detail.id;
    };
    window.addEventListener("bookdesk:highlight-deleted", rawListener);
    emitBookdesk("bookdesk:highlight-deleted", { id: "hl-1" });
    expect(rawHeard).toBe("hl-1");
    window.removeEventListener("bookdesk:highlight-deleted", rawListener);
  });
});
