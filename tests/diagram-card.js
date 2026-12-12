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
const cancelledTurns = [];
const copiedPngs = [];
const savedPngs = [];
let slowDiagramResolver = null;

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
      nodesJson: JSON.stringify([
        {
          id: "seed-card-1",
          type: "text",
          position: { x: 40, y: 40 },
          data: {
            title: "旧信中的约定",
            quote: "北方有一封未曾拆封的家族旧信。",
            body: "暗示主角必须离开故乡。",
            source: "北方旧信 · 第一章",
            sourceBookId: "book-1",
          },
          style: { width: 260 },
        },
        {
          id: "seed-card-2",
          type: "text",
          position: { x: 40, y: 260 },
          data: {
            title: "南方商道的秩序",
            quote: "商路靠契约而不是血缘维系。",
            body: "与北方家族传统形成鲜明对照。",
            source: "南方商录 · 第三章",
            sourceBookId: "book-2",
          },
          style: { width: 260 },
        },
      ]),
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
          author: "测试作者甲",
          language: "zh",
          coverRelPath: null,
          epubRelPath: "books/book-1/book.epub",
          collection: null,
          importedAt: 1,
        },
        {
          id: "book-2",
          title: "南方商录",
          author: "测试作者乙",
          language: "zh",
          coverRelPath: null,
          epubRelPath: "books/book-2/book.epub",
          collection: null,
          importedAt: 2,
        },
      ];
    }
    if (method === "Library.TakePendingOpenFiles") return [];
    if (method === "Reading.ListProgress" || method === "Reading.ListBookmarks" || method === "Library.ListBackups") return [];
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
    if (method === "Reading.GetProgress") {
      if (args[0] === "book-2") {
        return {
          bookId: "book-2",
          cfi: "epubcfi(/6/6!/4/2)",
          spineIndex: 2,
          percent: 0.25,
          chapter: "第三章 契约之城",
          updatedAt: 2,
        };
      }
      return {
        bookId: args[0],
        cfi: "epubcfi(/6/10!/4/2)",
        spineIndex: 4,
        percent: 0.42,
        chapter: "第四章 北行前夜",
        updatedAt: 1,
      };
    }
    if (method === "Reading.SaveSettings" || method === "Reading.SetLastMode" || method === "Reading.SetLastBook") {
      return;
    }
    if (method === "Share.CopyDiagramPNG") {
      copiedPngs.push(args[0]);
      return;
    }
    if (method === "Share.SaveDiagramPNG") {
      savedPngs.push({ title: args[0], png: args[1] });
      return { path: `/tmp/${args[0]}.png`, cancelled: false };
    }
    if (method === "Board.List") {
      return [...boards.values()].map((b) => ({ id: b.id, name: b.name, folder: null, updatedAt: b.updatedAt }));
    }
    if (method === "Board.Load") return boards.get(args[0]) ?? null;
    if (method === "Board.Save") {
      boards.set(args[0].id, args[0]);
      return;
    }
    if (method === "Ai.WarmUp") return;
    if (method === "Ai.Cancel") {
      cancelledTurns.push(args[0]);
      if (slowDiagramResolver) {
        slowDiagramResolver({ ok: false, text: "", message: "已停止。" });
        slowDiagramResolver = null;
      }
      return;
    }
    if (method === "Ai.Ask") {
      return { ok: true, text: "这段话点出了信件与人物动身之间的因果关系。", message: "" };
    }
    if (method === "Ai.Diagram") {
      const input = args[0];
      diagramCalls.push(input);
      if (String(input.prompt).includes("慢请求")) {
        for (const fn of listeners.get("acp:update") ?? []) {
          fn({ turnId: input.turnId, kind: "text", text: '{"diagram":1,"steps":[{"say":"第一步"' });
        }
        return await new Promise((resolve) => {
          slowDiagramResolver = resolve;
        });
      }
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
  const panel = await waitFor(
    () => {
      const el = document.querySelector(".diagramgen-panel");
      return el && !el.classList.contains("is-hidden") ? el : null;
    },
    "打开画布轻量「画图解」浮层",
  );
  assert(panel && !panel.classList.contains("is-hidden"), "打开画布轻量「画图解」浮层");

  // 2. 验证自动带入整块画布的两张跨书原卡 + 自动多选两本参考书籍
  const bookPills = [...panel.querySelectorAll(".diagramgen-book-pill")];
  const pickedPills = bookPills.filter((b) => b.classList.contains("is-picked"));
  assert(
    pickedPills.length === 2,
    `自动勾选了画布卡片涉及的两本参考书籍（实际 ${pickedPills.length} 本）`,
  );
  assert(
    panel.textContent.includes("整块画布 (2)") && panel.textContent.includes("跨书联动"),
    "专题白板自动切换为跨书联动与整板卡片分析模式",
  );
  const chip = panel.querySelector(".diagramgen-chip");
  chip.click();
  await wait(50);
  const goBtn = [...panel.querySelectorAll("button")].find((b) => b.textContent.includes("画到画布"));
  goBtn.click();

  // 3. 等待图解卡落到画布并验证：多书各自持久化进度（book-1=4, book-2=2）+ 卡片出处 + 自动自修闭环
  const card = await waitFor(() => document.querySelector(".diagram-card"), "图解卡未落到画布");
  const firstBooks = diagramCalls[0].books ?? [];
  assert(
    firstBooks.length === 2 &&
      firstBooks.some((b) => b.bookId === "book-1" && b.currentSpineIndex === 4) &&
      firstBooks.some((b) => b.bookId === "book-2" && b.currentSpineIndex === 2),
    "多书分析请求为每本书各自解析了真实的持久化阅读进度",
  );
  assert(
    String(diagramCalls[0].cardContext).includes("出处：北方旧信 · 第一章") &&
      String(diagramCalls[0].cardContext).includes("出处：南方商录 · 第三章") &&
      String(diagramCalls[0].cardContext).includes("[id=seed-card-1]"),
    "画布卡片上下文完整携带卡片 ID 与所属书名章节出处",
  );
  assert(diagramCalls.length === 2, `初版剧本报错后自动触发自修闭环（实际调用 ${diagramCalls.length} 次）`);
  assert(Boolean(diagramCalls[1].checkFeedback), "自修请求携带静态几何检查反馈");
  assert(card.textContent.includes("事件因果图解"), "图解卡标题渲染正确");

  const canvas = await waitFor(
    () => {
      const el = card.querySelector("canvas.diagram-canvas");
      return el && el.width > 0 && el.height > 0 ? el : null;
    },
    "roughjs 手绘 Canvas 渲染成功",
  );
  assert(canvas && canvas.width > 0 && canvas.height > 0, "roughjs 手绘 Canvas 渲染成功");

  // 4. 点击播放、测试播放中「从头播放」重置进度、以及「上一步 / 下一步」按步查看
  const playBtn = card.querySelector('button[aria-label="播放动画"]');
  playBtn.click();
  await wait(350);
  assert(Boolean(card.querySelector('button[aria-label="暂停"]')), "点击播放后切到播放状态");
  card.querySelector('button[aria-label="从头播放"]').click();
  await wait(80);
  const seekAfterReplay = Number(card.querySelector(".diagram-seek").value);
  assert(seekAfterReplay < 150, `播放中点击「从头播放」正确回到起点（seek=${seekAfterReplay}）`);

  const stepCount = card.querySelector(".diagram-step-count");
  assert(stepCount && stepCount.textContent.includes("1/2"), "多步图解显示当前步数 1/2");
  card.querySelector('button[aria-label="下一步"]').click();
  await wait(60);
  assert(stepCount.textContent.includes("2/2"), "点击「下一步」跳转到第 2 步并暂停");
  card.querySelector('button[aria-label="上一步"]').click();
  await wait(60);
  assert(stepCount.textContent.includes("1/2"), "点击「上一步」退回第 1 步");

  // 5. 点开「微调」行内对话框并输入修改指令，验证保留多书 sourceBooks 上下文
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
  assert(
    Boolean(diagramCalls[2].existingScript) && (diagramCalls[2].books ?? []).length === 2,
    "多书图解卡微调保留原图解 JSON 及全部 2 本参考书上下文",
  );

  // 5.1 测试「撤回上一版」与放大播放、复制/保存 PNG
  const revertBtn = await waitFor(
    () => [...card.querySelectorAll(".diagram-refine-toggle")].find((b) => b.textContent.includes("撤回")),
    "微调后未显示「撤回」按钮",
  );
  revertBtn.click();
  await waitFor(() => !card.textContent.includes("红色标出核心冲突"), "点击撤回未恢复上一版图解");
  assert(true, "微调后支持一键「撤回」恢复上一版图解");

  card.querySelector('button[aria-label="复制高清图片"]').click();
  await waitFor(() => copiedPngs.length === 1 && copiedPngs[0].startsWith("data:image/png"), "复制高清 PNG 失败");
  card.querySelector('button[aria-label="保存 PNG 图片"]').click();
  await waitFor(() => savedPngs.length === 1, "保存 PNG 失败");
  assert(true, "图解卡支持一键复制和保存 2x 高清 PNG");

  card.querySelector('button[aria-label="放大播放"]').click();
  const lightbox = await waitFor(() => document.querySelector(".diagram-lightbox-panel"), "放大播放弹窗未打开");
  assert(Boolean(lightbox.querySelector("canvas.diagram-canvas")), "放大播放弹窗正常渲染高清画布");
  lightbox.querySelector('button[title="关闭（Esc）"]').click();
  await waitFor(() => !document.querySelector(".diagram-lightbox-panel"), "放大播放弹窗未关闭");

  // 5.2 测试浮层流式进度提示 + 点击「停止」调用 Ai.Cancel
  toolBtn.click();
  await wait(60);
  const ta = panel.querySelector(".imagegen-prompt");
  const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
  taSetter.call(ta, "这是一个慢请求用于测试停止");
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  await wait(40);
  [...panel.querySelectorAll("button")].find((b) => b.textContent.includes("画到画布")).click();
  await waitFor(() => panel.textContent.includes("正在绘制第 1 步"), "未显示流式步骤进度文案");
  const stopBtn = await waitFor(
    () => [...panel.querySelectorAll("button")].find((b) => b.textContent.includes("停止")),
    "生成中未显示停止按钮",
  );
  stopBtn.click();
  await waitFor(() => cancelledTurns.length === 1, "点击停止未调用 Ai.Cancel");
  assert(true, "流式进度实时提示，点击「停止」正确取消后端请求");
  toolBtn.click();
  await wait(50);

  // 6. 点击图解卡上的「拆成卡片」，验证拆出真实可编辑 TextNode + 带标签连线，并可一键撤销
  const explodeBtn = [...card.querySelectorAll(".diagram-refine-toggle")].find((b) =>
    b.textContent.includes("拆成卡片"),
  );
  explodeBtn.click();
  await waitFor(() => document.querySelectorAll(".text-card").length === 5, "拆成卡片后未在原有 2 张基础上铺出 3 张真实文字卡");
  const undoBar = await waitFor(() => document.querySelector(".graph-undo-bar"), "未显示一键撤销栏");
  assert(undoBar.textContent.includes("3 张可编辑卡片"), "拆成卡片并弹出撤销提示");

  // 撤销本次铺图，确认 3 张新卡被干净撤回，原有 2 张种子卡不受影响
  undoBar.querySelector(".graph-undo-btn").click();
  await waitFor(() => document.querySelectorAll(".text-card").length === 2, "撤销后卡片未恢复到原有 2 张");
  assert(true, "一键撤销干净撤回刚才铺出的卡片且保留原有卡片");

  // 7. 再次通过轻量浮层的「铺成卡片网」模式一步直接铺出真实卡片网并自动回连原卡
  toolBtn.click();
  await wait(80);
  const boardModeBtn = [...panel.querySelectorAll('[role="radio"]')].find((b) =>
    b.textContent.includes("铺成卡片网"),
  );
  boardModeBtn.click();
  await wait(40);
  panel.querySelector(".diagramgen-chip").click();
  await wait(40);
  const layBtn = [...panel.querySelectorAll("button")].find((b) => b.textContent.includes("铺到画布"));
  layBtn.click();
  await waitFor(() => document.querySelectorAll(".text-card").length === 5, "「铺成卡片网」模式未铺出 3 张卡片");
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

  // 再次点「重画图解」，确认原地替换书桌上同一张图解卡而不是再多一张
  const redrawBtn = await waitFor(() => {
    const pop = document.querySelector(".explain-popover");
    return [...pop.querySelectorAll("button")].find((b) => b.textContent.includes("重画图解") && !b.disabled);
  }, "未切换到「重画图解」按钮");
  redrawBtn.click();
  await wait(250);
  assert(
    document.querySelectorAll(".diagram-card").length === 2,
    "ExplainPopover 连续点「重画图解」原地替换画布卡，不产生重复卡片",
  );

  // 等待防抖落盘并确认画布序列化保留了 diagram 节点、带标签连线以及回连原卡的溯源虚线
  const savedBoard = await waitFor(() => {
    const b = boards.get("board-1");
    if (!b) return null;
    const ns = JSON.parse(b.nodesJson);
    const es = JSON.parse(b.edgesJson);
    if (
      ns.filter((n) => n.type === "diagram").length === 2 &&
      ns.filter((n) => n.type === "text").length === 5 &&
      es.some((e) => e.label === "揭示")
    ) {
      return { ns, es };
    }
    return null;
  }, "画布自动保存未在预期内完成持久化");
  assert(
    savedBoard.ns.filter((n) => n.type === "diagram").length === 2 &&
      savedBoard.ns.filter((n) => n.type === "text").length === 5,
    "画布自动保存完整持久化了图解卡与原卡/铺出卡片",
  );
  assert(
    savedBoard.es.some((e) => e.label === "揭示") && savedBoard.es.some((e) => e.label === "驱动"),
    "画布自动保存保留了带文字标签的连线",
  );
  assert(
    savedBoard.es.some((e) => e.source === "seed-card-1") &&
      savedBoard.es.some((e) => e.source === "seed-card-2"),
    "图解与铺出卡片自动回连到了原始跨书摘录卡",
  );

  resultsEl.textContent = `ALL PASS (${log.length})\n${log.join("\n")}`;
  window.__TEST_DONE = "PASS";
} catch (err) {
  resultsEl.textContent = `FAIL: ${err instanceof Error ? err.stack || err.message : String(err)}\n${log.join("\n")}`;
  window.__TEST_DONE = "FAIL";
}
