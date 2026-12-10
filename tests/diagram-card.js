// 动态图解卡端到端回归：
// 1. 工具栏呼出「画图解」轻量浮层并生成图解卡（验证自动几何校验 + 静默自修闭环）
// 2. 画布上呈现 DiagramNode 手绘尾帧、点击播放动画、拖动进度条
// 3. 点「微调」行内对话更新图解并落回画布
// 4. ExplainPopover 里「画成图解」在气泡内预览播放并同步落到书桌
import React from "react";
import { createRoot } from "react-dom/client";
import "../src/styles.css";

const listeners = new Map();
const diagramCalls = [];

// 故意在第一次调用返回一个带重叠 + 穿框 + 错误引用的坏脚本，验证自动自修闭环
const BROKEN_SCRIPT = {
  diagram: 1,
  title: "初版草图",
  steps: [
    {
      say: "先看原因再看结果。",
      do: [
        { at: "原因", add: { id: "a", type: "rectangle", x: 100, y: 180, width: 180, height: 80, label: "原因" } },
        { at: "结果", add: { id: "l1", type: "arrow", from: "a", to: "not-exist" } },
      ],
    },
  ],
};

const CLEAN_SCRIPT = {
  diagram: 1,
  title: "事件因果图解",
  structure: "flow",
  steps: [
    {
      say: "主角发现旧信件，这是整个转折的起点。",
      do: [
        {
          at: "旧信件",
          add: { id: "letter", type: "rectangle", x: 90, y: 180, width: 200, height: 92, label: "发现旧信件", color: "blue" },
        },
      ],
    },
    {
      say: "信件揭示了家族约定，推动他动身前往北方。",
      do: [
        {
          at: "家族约定",
          add: { id: "vow", type: "ellipse", x: 390, y: 180, width: 200, height: 92, label: "家族约定", color: "yellow" },
        },
        {
          at: "推动",
          add: { id: "north", type: "rectangle", x: 690, y: 180, width: 190, height: 92, label: "前往北方", color: "teal" },
        },
        { add: { id: "e1", type: "arrow", from: "letter", to: "vow", label: "揭示", color: "ink" } },
        { add: { id: "e2", type: "arrow", from: "vow", to: "north", label: "驱动", color: "orange" } },
        { send: { along: ["e1", "e2"], color: "red" } },
      ],
      pause: 0.4,
    },
  ],
};

const REFINED_SCRIPT = {
  diagram: 1,
  title: "事件因果图解（红色标出核心冲突）",
  structure: "flow",
  steps: [
    {
      say: "旧信件直指核心冲突，推动人物做出抉择。",
      do: [
        {
          at: "旧信件",
          add: { id: "letter", type: "rectangle", x: 110, y: 175, width: 210, height: 96, label: "发现旧信件", color: "blue" },
        },
        {
          at: "核心冲突",
          add: { id: "conflict", type: "diamond", x: 400, y: 165, width: 170, height: 116, label: "核心冲突", color: "red" },
        },
        {
          at: "抉择",
          add: { id: "choice", type: "rectangle", x: 660, y: 175, width: 200, height: 96, label: "远行抉择", color: "teal" },
        },
        { add: { id: "c1", type: "arrow", from: "letter", to: "conflict", color: "red" } },
        { add: { id: "c2", type: "arrow", from: "conflict", to: "choice", color: "orange" } },
        { pulse: "conflict" },
      ],
    },
  ],
};

const boards = new Map([
  [
    "board-1",
    {
      id: "board-1",
      name: "图解验证画布",
      viewportJson: JSON.stringify({ x: 0, y: 0, zoom: 1 }),
      nodesJson: JSON.stringify([]),
      edgesJson: JSON.stringify([]),
      updatedAt: 1,
    },
  ],
]);

window.mygo = {
  on(name, listener) {
    const list = listeners.get(name) ?? new Set();
    list.add(listener);
    listeners.set(name, list);
    return () => list.delete(listener);
  },
  once() {
    return () => {};
  },
  async call(method, ...args) {
    if (method === "Library.List") {
      return [
        {
          id: "book-1",
          title: "北方旧信",
          author: "测试作者",
          language: "zh",
          coverRelPath: null,
          epubRelPath: "books/book-1/book.epub",
          collection: null,
          importedAt: 1,
        },
      ];
    }
    if (method === "Library.TakePendingOpenFiles") return [];
    if (method === "Notes.ListHighlights") return [];
    if (method === "Notes.SaveCard") {
      const input = args[0] ?? {};
      return { id: input.id || `card-${crypto.randomUUID()}`, ...input, createdAt: 1, updatedAt: 1 };
    }
    if (method === "Notes.DeleteCard") return;
    if (method === "Reading.GetSettings") {
      return {
        theme: "paper",
        fontSize: 18,
        lineHeight: 1.75,
        columnWidth: 960,
        fontFamily: "",
        vertical: false,
        han: "none",
        spread: false,
        zen: false,
      };
    }
    if (method === "Reading.GetState") return { lastMode: "desk", lastBookId: "" };
    if (method === "Reading.SaveSettings" || method === "Reading.SetLastMode" || method === "Reading.SetLastBook") {
      return;
    }
    if (method === "Board.List") {
      return [...boards.values()].map((b) => ({ id: b.id, name: b.name, folder: null, updatedAt: b.updatedAt }));
    }
    if (method === "Board.Load") return boards.get(args[0]) ?? null;
    if (method === "Board.Save") {
      boards.set(args[0].id, args[0]);
      return;
    }
    if (method === "Ai.WarmUp" || method === "Ai.Cancel") return;
    if (method === "Ai.Ask") {
      return { ok: true, text: "这段话点出了信件与人物动身之间的因果关系。", message: "" };
    }
    if (method === "Ai.Diagram") {
      const input = args[0];
      diagramCalls.push(input);
      if (input.checkFeedback) {
        return { ok: true, text: JSON.stringify(CLEAN_SCRIPT), message: "" };
      }
      if (input.existingScript) {
        return { ok: true, text: JSON.stringify(REFINED_SCRIPT), message: "" };
      }
      if (diagramCalls.length === 1) {
        return { ok: true, text: JSON.stringify(BROKEN_SCRIPT), message: "" };
      }
      return { ok: true, text: JSON.stringify(CLEAN_SCRIPT), message: "" };
    }
    if (method === "Chat.Save") return;
    throw new Error(`未声明的调用：${method}`);
  },
};

const { default: App } = await import("../src/App.tsx");
const { default: ExplainPopover } = await import("../src/components/reader/ExplainPopover.tsx");

const rootEl = document.getElementById("root");
const resultsEl = document.getElementById("results");

function Harness() {
  const [showPopover, setShowPopover] = React.useState(false);
  React.useEffect(() => {
    window.__showExplainPopover = setShowPopover;
  }, []);
  return React.createElement(
    React.Fragment,
    null,
    React.createElement(App),
    showPopover
      ? React.createElement(
          "div",
          {
            style: {
              position: "fixed",
              right: 24,
              bottom: 24,
              width: 480,
              height: 480,
              zIndex: 999,
            },
          },
          React.createElement(ExplainPopover, {
            session: {
              bookId: "book-1",
              bookTitle: "北方旧信",
              mode: "explain",
              selection: "他拆开旧信件，决定明日北行。",
              cfiRange: "epubcfi(/6/4)",
              x: 240,
              y: 60,
              flip: false,
              source: "北方旧信 · 第一章",
              location: {
                bookId: "book-1",
                cfi: "epubcfi(/6/4)",
                spineIndex: 0,
                href: "ch1.xhtml",
                pageLabel: "第一章",
                charOffset: null,
              },
            },
            onClose: () => setShowPopover(false),
            onSave: () => true,
          }),
        )
      : null,
  );
}

createRoot(rootEl).render(React.createElement(Harness));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 5000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const val = fn();
    if (val) return val;
    await wait(40);
  }
  throw new Error(`超时：${label}`);
}

const log = [];
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
  log.push(`PASS ${msg}`);
}

try {
  // 1. 点击工具栏「画一张动态图解」按钮
  const toolBtn = await waitFor(
    () => document.querySelector('button[title="画一张动态图解"]'),
    "找不到工具栏画图解按钮",
  );
  toolBtn.click();
  await wait(80);

  const panel = document.querySelector(".diagramgen-panel");
  assert(panel && !panel.classList.contains("is-hidden"), "打开画布轻量「画图解」浮层");

  // 2. 点选一个快捷提示并点击「画到画布」
  const chip = panel.querySelector(".diagramgen-chip");
  chip.click();
  await wait(50);
  const goBtn = [...panel.querySelectorAll("button")].find((b) => b.textContent.includes("画到画布"));
  goBtn.click();

  // 3. 等待图解卡落到画布并验证自动自修闭环触发了第 2 次修复请求
  const card = await waitFor(() => document.querySelector(".diagram-card"), "图解卡未落到画布");
  assert(diagramCalls.length === 2, `初版剧本报错后自动触发自修闭环（实际调用 ${diagramCalls.length} 次）`);
  assert(Boolean(diagramCalls[1].checkFeedback), "自修请求携带静态几何检查反馈");
  assert(card.textContent.includes("事件因果图解"), "图解卡标题渲染正确");

  const canvas = card.querySelector("canvas.diagram-canvas");
  assert(canvas && canvas.width > 0 && canvas.height > 0, "roughjs 手绘 Canvas 渲染成功");

  // 4. 点击播放按钮，确认进度条与时间变化
  const playBtn = card.querySelector('button[aria-label="播放动画"]');
  playBtn.click();
  await wait(300);
  assert(Boolean(card.querySelector('button[aria-label="暂停"]')), "点击播放后切到播放状态");
  card.querySelector('button[aria-label="暂停"]').click();
  await wait(50);

  // 5. 点开「微调」行内对话框并输入修改指令
  const refineToggle = [...card.querySelectorAll(".diagram-refine-toggle")].find((b) =>
    b.textContent.includes("微调"),
  );
  refineToggle.click();
  await wait(60);
  const refineInput = await waitFor(() => card.querySelector(".diagram-refine input"), "微调输入框未展开");
  const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  nativeSetter.call(refineInput, "用红色菱形标出核心冲突");
  refineInput.dispatchEvent(new Event("input", { bubbles: true }));
  await wait(50);
  card.querySelector(".diagram-refine-send").click();

  await waitFor(() => card.textContent.includes("红色标出核心冲突"), "微调后图解未原地刷新");
  assert(Boolean(diagramCalls[2].existingScript), "微调请求带上了原图解 JSON");

  // 6. 点击图解卡上的「拆成卡片」，验证拆出真实可编辑 TextNode + 带标签连线，并可一键撤销
  const explodeBtn = [...card.querySelectorAll(".diagram-refine-toggle")].find((b) =>
    b.textContent.includes("拆成卡片"),
  );
  explodeBtn.click();
  await waitFor(() => document.querySelectorAll(".text-card").length === 3, "拆成卡片后未铺出 3 张真实文字卡");
  const undoBar = await waitFor(() => document.querySelector(".graph-undo-bar"), "未显示一键撤销栏");
  assert(undoBar.textContent.includes("3 张可编辑卡片"), "拆成卡片并弹出撤销提示");

  // 撤销本次铺图，确认 3 张卡被干净撤回
  undoBar.querySelector(".graph-undo-btn").click();
  await waitFor(() => document.querySelectorAll(".text-card").length === 0, "撤销后卡片未被撤回");
  assert(true, "一键撤销干净撤回刚才铺出的卡片");

  // 7. 再次通过轻量浮层的「铺成卡片网」模式一步直接铺出真实卡片网
  toolBtn.click();
  await wait(80);
  const boardModeBtn = [...panel.querySelectorAll('[role="radio"]')].find((b) =>
    b.textContent.includes("铺成卡片网"),
  );
  boardModeBtn.click();
  await wait(40);
  chip.click();
  await wait(40);
  const layBtn = [...panel.querySelectorAll("button")].find((b) => b.textContent.includes("铺到画布"));
  layBtn.click();
  await waitFor(() => document.querySelectorAll(".text-card").length === 3, "「铺成卡片网」模式未铺出 3 张卡片");
  await waitFor(() => document.body.textContent.includes("揭示"), "带标签箭头未渲染到画布");
  assert(true, "轻量浮层「铺成卡片网」模式直接铺出真实可编辑卡片与带标签连线");

  // 8. 打开 ExplainPopover 并点击「画成图解」
  window.__showExplainPopover(true);
  const drawBtn = await waitFor(() => {
    const pop = document.querySelector(".explain-popover");
    if (!pop) return null;
    const btn = [...pop.querySelectorAll("button")].find((b) => b.textContent.includes("画成图解"));
    return btn && !btn.disabled ? btn : null;
  }, "ExplainPopover 的「画成图解」按钮未就绪");
  drawBtn.click();

  await waitFor(() => document.querySelector(".explain-diagram-preview canvas"), "气泡内图解预览未出现");
  await waitFor(() => document.querySelectorAll(".diagram-card").length === 2, "气泡画图未同步落成书桌第二张图解卡");
  assert(true, "ExplainPopover「画成图解」气泡预览播放并同步落到书桌");

  // 等待防抖落盘并确认画布序列化保留了 diagram 节点与带标签连线
  const savedBoard = await waitFor(() => {
    const b = boards.get("board-1");
    if (!b) return null;
    const ns = JSON.parse(b.nodesJson);
    const es = JSON.parse(b.edgesJson);
    if (
      ns.filter((n) => n.type === "diagram").length === 2 &&
      ns.filter((n) => n.type === "text").length === 3 &&
      es.some((e) => e.label === "揭示")
    ) {
      return { ns, es };
    }
    return null;
  }, "画布自动保存未在预期内完成持久化");
  assert(
    savedBoard.ns.filter((n) => n.type === "diagram").length === 2 &&
      savedBoard.ns.filter((n) => n.type === "text").length === 3,
    "画布自动保存完整持久化了图解卡与铺出的 3 张真实文字卡",
  );
  assert(
    savedBoard.es.some((e) => e.label === "揭示") && savedBoard.es.some((e) => e.label === "驱动"),
    "画布自动保存保留了带文字标签的连线",
  );

  resultsEl.textContent = `ALL PASS (${log.length})\n${log.join("\n")}`;
  window.__TEST_DONE = "PASS";
} catch (err) {
  resultsEl.textContent = `FAIL: ${err instanceof Error ? err.stack || err.message : String(err)}\n${log.join("\n")}`;
  window.__TEST_DONE = "FAIL";
}
