import { expect, test } from "bun:test";
import { clampExplainPopover, placeSelectionPopover } from "../src/lib/popover";
import {
  adoptAskTurn,
  appendAskTurn,
  askScopeHint,
  beginAskTurn,
  expireUnclaimedRetain,
  finishAskTurn,
  formatAskTranscript,
  readAskTurn,
  releaseAskTurn,
  requestKeyFor,
  retainAskTurn,
  sessionKeyFor,
} from "../src/lib/useAskSession";
import {
  chooseVisibleText,
  frameVisibleWindow,
  pageEdgeProbePoints,
  preferLaterEnd,
  visibleProbePoint,
} from "../src/lib/visiblePage";
import { canSaveAiCard } from "../src/lib/aiCard";
import { chatSessionKey } from "../src/lib/chatSession";
import { outboundAskMode, unclaimedRetainMs } from "../src/lib/useAskSession";
import { aiCardTitle, planAiCardLink, type LinkableNode } from "../src/lib/aiCard";

test("selection popover flips near the bottom and clamps to the host", () => {
  const low = placeSelectionPopover({
    hostWidth: 800,
    hostHeight: 600,
    rectLeft: 100,
    rectTop: 560,
    rectWidth: 40,
    rectHeight: 20,
  });
  expect(low.flip).toBe(true);
  expect(low.y).toBe(552);
  // 浮层按 240px 半宽夹紧，选区靠左时中心不会小于半宽。
  expect(low.x).toBe(240);

  const edge = placeSelectionPopover({
    hostWidth: 400,
    hostHeight: 500,
    rectLeft: 380,
    rectTop: 40,
    rectWidth: 20,
    rectHeight: 16,
  });
  expect(edge.flip).toBe(false);
  expect(edge.x).toBe(240);
  expect(edge.y).toBe(56);
});

test("explain popover stays inside a short book card", () => {
  const below = clampExplainPopover({
    anchorX: 200,
    anchorY: 80,
    preferAbove: false,
    hostWidth: 640,
    hostHeight: 520,
  });
  expect(below.above).toBe(false);
  expect(below.left).toBe(200);
  expect(below.top).toBe(88);
  expect(below.maxHeight).toBeLessThanOrEqual(420);

  const above = clampExplainPopover({
    anchorX: 620,
    anchorY: 480,
    preferAbove: true,
    hostWidth: 640,
    hostHeight: 520,
  });
  expect(above.above).toBe(true);
  expect(above.left).toBeLessThanOrEqual(640 - 170);
  expect(above.top).toBeGreaterThanOrEqual(8);
  expect(above.top + above.maxHeight).toBeLessThanOrEqual(480);
});

test("scope hint tells the truth about famous plots", () => {
  expect(askScopeHint(false)).toContain("后文不会发给模型");
  expect(askScopeHint(false)).toContain("名著");
  expect(askScopeHint(true)).toContain("后面的章节");
});

test("transcript keeps the question and the answer", () => {
  expect(
    formatAskTranscript([
      { role: "user", text: "解释这段文字" },
      { role: "assistant", text: "这是在说河。" },
      { role: "error", text: "忽略" },
    ]),
  ).toBe("问：解释这段文字\n\n答：这是在说河。");
});

test("ai card reuses the excerpt and links a new answer card", () => {
  const nodes: LinkableNode[] = [
    {
      id: "excerpt-1",
      type: "text",
      data: {
        quote: "河  上  有船",
        sourceBookId: "book-1",
        quoteLocation: { bookId: "book-1", cfi: "epubcfi(/6/4!/4)" },
        kind: "excerpt",
      },
    },
    {
      id: "old-ai",
      type: "text",
      data: {
        quote: "河上有船",
        sourceBookId: "book-1",
        quoteLocation: { bookId: "book-1", cfi: "epubcfi(/6/4!/4)" },
        kind: "ai",
      },
    },
  ];
  const plan = planAiCardLink({
    nodes,
    bookId: "book-1",
    quote: "河上有船",
    cfi: "epubcfi(/6/4!/4)",
    mode: "explain",
    excerptId: "new-excerpt",
    aiId: "new-ai",
  });
  expect(plan.createExcerpt).toBe(false);
  expect(plan.excerptId).toBe("excerpt-1");
  expect(plan.aiId).toBe("new-ai");
  expect(plan.title).toBe(aiCardTitle("explain"));
  expect(aiCardTitle("ask")).toBe("问 AI");
});

test("ai card creates an excerpt when the highlight has no card yet", () => {
  const plan = planAiCardLink({
    nodes: [],
    bookId: "book-1",
    quote: "河上有船",
    cfi: "epubcfi(/6/4)",
    mode: "ask",
    excerptId: "new-excerpt",
    aiId: "new-ai",
  });
  expect(plan.createExcerpt).toBe(true);
  expect(plan.excerptId).toBe("new-excerpt");
  expect(plan.aiId).toBe("new-ai");
});

test("expand keeps the partial answer for the sidebar to adopt", () => {
  const request = {
    bookId: "book-handoff",
    bookTitle: "书",
    mode: "explain" as const,
    selection: "一句",
  };
  const key = requestKeyFor(request);
  beginAskTurn(key, "turn-handoff", true);
  expect(appendAskTurn("turn-handoff", "text", "半截")).toBe(true);
  retainAskTurn(request);
  expect(releaseAskTurn(key, "turn-handoff")).toBe("keep");
  expect(readAskTurn(key)?.text).toBe("半截");
  expect(readAskTurn(key)?.allowFuture).toBe(true);

  const adopted = adoptAskTurn(key);
  expect(adopted?.text).toBe("半截");
  expect(adopted?.retain).toBe(false);
  expect(appendAskTurn("turn-handoff", "text", "回答")).toBe(true);
  expect(readAskTurn(key)?.text).toBe("半截回答");
  expect(finishAskTurn(key, "turn-handoff")).toBe(true);
  expect(readAskTurn(key)).toBeNull();
  expect(finishAskTurn(key, "turn-handoff")).toBe(false);
});

test("closing the popover drops an in-flight turn instead of handing it off", () => {
  const key = "ask:close:handoff";
  beginAskTurn(key, "turn-close");
  expect(appendAskTurn("turn-close", "text", "不会留下")).toBe(true);
  expect(releaseAskTurn(key, "turn-close")).toBe("cancel");
  expect(readAskTurn(key)).toBeNull();
  expect(finishAskTurn(key, "turn-close")).toBe(false);
});

test("session key changes when the reader moves back or closes later chapters", () => {
  const here = sessionKeyFor("book", "同一句", 1, false);
  expect(sessionKeyFor("book", "同一句", 1, false)).toBe(here);
  expect(sessionKeyFor("book", "同一句", 3, false)).not.toBe(here);
  expect(sessionKeyFor("book", "同一句", 1, true)).not.toBe(here);
});

test("an expand nobody adopts is cancelled", () => {
  const request = {
    bookId: "book-orphan",
    bookTitle: "书",
    mode: "explain" as const,
    selection: "一句",
  };
  const key = requestKeyFor(request);
  beginAskTurn(key, "turn-orphan");
  retainAskTurn(request);
  expect(releaseAskTurn(key, "turn-orphan")).toBe("keep");
  expect(expireUnclaimedRetain(key, "turn-orphan")).toBe(true);
  expect(readAskTurn(key)).toBeNull();
});

test("a follow-up leaves explain mode, but a closer look stays there", () => {
  expect(outboundAskMode("explain", "解释这段文字")).toBe("explain");
  expect(outboundAskMode("explain", "再讲详细一些，把关键的地方展开。")).toBe("explain");
  expect(outboundAskMode("explain", "这句话到底在说谁")).toBe("ask");
});

test("geometry wins when the CFI range runs into the next page", () => {
  const page = "这一页能看见的句子。";
  const cfi = `${page}下一页才出现的句子。`;
  expect(chooseVisibleText(cfi, page)).toBe(page);
  expect(chooseVisibleText(cfi, page).includes("下一页")).toBe(false);
  expect(chooseVisibleText("下一页的整段。", "")).toBe("");
});

test("page-end probe stays inside the page", () => {
  const view = { left: 10, top: 20, right: 800, bottom: 600 };
  const end = visibleProbePoint(view, "end", false);
  expect(end.x).toBeLessThan(view.right);
  expect(end.y).toBeLessThan(view.bottom);
  expect(end.x).toBeGreaterThan(view.right - 4);
  expect(end.y).toBeGreaterThan(view.bottom - 4);
  const start = visibleProbePoint(view, "start", false);
  expect(start.x).toBeGreaterThan(view.left);
  expect(start.y).toBeGreaterThan(view.top);
  expect(start.x).toBeLessThan(view.right);
  for (const point of pageEdgeProbePoints(view, false)) {
    expect(point.x).toBeGreaterThan(view.left);
    expect(point.x).toBeLessThan(view.right);
    expect(point.y).toBeGreaterThan(view.top);
    expect(point.y).toBeLessThan(view.bottom);
  }
  const horizontal = pageEdgeProbePoints(view, false);
  const horizontalEnd = visibleProbePoint(view, "end", false);
  expect(horizontal).toHaveLength(4);
  expect(horizontal.some((point) => point.x !== horizontalEnd.x && point.y === horizontalEnd.y)).toBe(true);
  const vertical = pageEdgeProbePoints(view, true);
  const verticalEnd = visibleProbePoint(view, "end", true);
  expect(vertical).toHaveLength(4);
  for (const point of vertical) {
    expect(point.x).toBe(verticalEnd.x);
    expect(point.y).toBeGreaterThan(view.top);
    expect(point.y).toBeLessThan(view.bottom);
  }
  const probe = (end: number) => ({
    end,
    compareBoundaryPoints(how: number, other: { end: number }) {
      expect(how).toBe(2);
      return end - other.end;
    },
  });
  const later = preferLaterEnd(probe(2), probe(9));
  expect(later.end).toBe(9);
  expect(preferLaterEnd(probe(9), probe(2)).end).toBe(9);
});

test("a failed highlight does not still create the AI card", () => {
  expect(canSaveAiCard(undefined, null)).toBe(false);
  expect(canSaveAiCard(undefined, "")).toBe(false);
  expect(canSaveAiCard(undefined, "hl-1")).toBe(true);
  expect(canSaveAiCard("hl-existing", null)).toBe(true);
});

test("character chat keys include the page and the later-chapter switch", () => {
  const here = chatSessionKey("book:alice", 2, false);
  expect(chatSessionKey("book:alice", 2, false)).toBe(here);
  expect(chatSessionKey("book:alice", 1, false)).not.toBe(here);
  expect(chatSessionKey("book:alice", 2, true)).not.toBe(here);
});

test("an expand nobody adopts is cancelled after the grace period", async () => {
  const request = {
    bookId: "book-orphan-timer",
    bookTitle: "书",
    mode: "explain" as const,
    selection: "等一会儿",
  };
  const key = requestKeyFor(request);
  beginAskTurn(key, "turn-orphan-timer");
  retainAskTurn(request);
  expect(readAskTurn(key)?.retain).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, unclaimedRetainMs + 80));
  expect(readAskTurn(key)).toBeNull();
});

test("visible window uses the host, not the chapter-wide iframe", () => {
  const view = frameVisibleWindow(
    { left: 0, top: 0, width: 800, height: 600 },
    { left: 0, top: 0, width: 8000, height: 600 },
  );
  expect(view.left).toBe(0);
  expect(view.right).toBe(800);
  expect(view.right).toBeLessThan(8000);
});
