import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import JSZip from "jszip";
import "../src/styles.css";
import { DEFAULT_READER_SETTINGS } from "../src/components/reader/settings";

if (document.documentElement.clientWidth === 0) {
  // 收起的浏览器面板不产生帧，且定时器会被节流；使用异步消息推进真实排版队列。
  const channel = new MessageChannel(), callbacks = new Map();
  let next = 1;
  channel.port1.onmessage = ({ data }) => {
    const callback = callbacks.get(data); callbacks.delete(data);
    callback?.(performance.now());
  };
  window.requestAnimationFrame = (callback) => {
    const id = next++; callbacks.set(id, callback); channel.port2.postMessage(id); return id;
  };
  window.cancelAnimationFrame = (id) => callbacks.delete(id);
}
const { default: CanvasLab } = await import("../src/components/canvas-lab/CanvasLab");
const { default: App } = await import("../src/App");
const { EpubCFI } = await import("epubjs");
const run = "canvas-lab-integration-2";
window.regression = { done: false, run };
const zip = new JSZip();
zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
zip.file("META-INF/container.xml", `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
zip.file("book.opf", `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">lab-test</dc:identifier><dc:title>白板阅读测试</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>`);
zip.file("nav.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">测试章</a></li></ol></nav></body></html>`);
zip.file("chapter.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>测试章</title></head><body><h1>白板阅读测试</h1>${Array.from({ length: 90 }, (_, i) => `<p>第${i + 1}段。${"阅读时移动白板不能重新加载正文或回退阅读位置。".repeat(8)}</p>`).join("")}</body></html>`);
const epubURL = URL.createObjectURL(await zip.generateAsync({ type: "blob", mimeType: "application/epub+zip" }));
const picture = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="green"/></svg>');
const snapshot = {
  nodes: [
    { id: "book", type: "book", position: { x: 20, y: 30 }, data: { bookId: "book-1", title: "白板阅读测试" }, style: { width: 640 } },
    { id: "note", type: "text", position: { x: 740, y: 30 }, data: { cardId: "original-note", title: "原笔记", body: "不能覆盖", sourceBookId: "book-1", quote: "原文", quoteLocation: { cfi: "epubcfi(/6/2)", charOffset: 8 } } },
    { id: "image", type: "image", position: { x: 740, y: 320 }, data: { src: picture, caption: "本机图片" } },
    { id: "person", type: "character", position: { x: 1120, y: 30 }, data: { characterId: "original-person", bookId: "book-1", name: "测试人物" } },
  ],
  edges: [{ id: "line", source: "book", target: "note" }],
  viewport: { x: 0, y: 0, zoom: 0.7 },
};
let labs = new Map(), calls = [], failSave = false, failOriginalSave = false, failLoad = false, editor;
let original = {
  id: "lab-source", name: "测试原画布", viewportJson: JSON.stringify(snapshot.viewport),
  nodesJson: JSON.stringify(snapshot.nodes), edgesJson: JSON.stringify(snapshot.edges), updatedAt: 1,
};
let latestProgress = null;
let sourceDeleted = false, failDelete = false;
const pendingChats = [], pendingImages = [], pendingAsks = [];
let failPick = false;
let deferredPick = false, resolvePick;
let resolveForget;
const otherBoard = { ...original, id: "other-board", name: "另一块画布", nodesJson: "[]", edgesJson: "[]" };
window.mygo = {
  on() { return () => {}; },
  async call(method, ...args) {
    calls.push({ method, args: structuredClone(args) });
    switch (method) {
      case "Board.LoadLab":
        if (failLoad) throw new Error("模拟读取失败");
        return structuredClone(labs.get(args[0]) ?? null);
      case "Board.SaveLab":
        if (failSave) throw new Error("模拟磁盘写入失败");
        if (sourceDeleted && args[0].boardId === original.id) throw new Error("CanvasLabSourceMissing");
        labs.set(args[0].boardId, structuredClone(args[0])); return;
      case "Board.List": return [...(sourceDeleted ? [] : [original]), otherBoard].map((b) => ({ ...b, folder: null }));
      case "Board.Load": return structuredClone(args[0] === otherBoard.id ? otherBoard : sourceDeleted ? null : original);
      case "Board.Delete":
        if (failDelete) throw new Error("模拟删除失败");
        sourceDeleted = true; labs.delete(args[0]); return;
      case "Board.Save":
        if (failOriginalSave) throw new Error("模拟原画布写入失败");
        original = structuredClone(args[0]); return;
      case "Library.List": return [{ id: "book-1", title: "白板阅读测试", author: null, collection: null }];
      case "Library.EpubURL": return epubURL;
      case "Notes.ListHighlights":
      case "Notes.ListCards":
      case "Characters.List":
      case "Fonts.List": return [];
      case "Notes.SaveHighlight": return { ...args[0], id: crypto.randomUUID(), note: null, createdAt: 1 };
      case "Reading.GetSettings": return { ...DEFAULT_READER_SETTINGS };
      case "Reading.GetState": return { lastMode: "desk", lastBookId: "" };
      case "Reading.GetProgress": return latestProgress;
      case "Reading.SaveProgress": latestProgress = args[0]; return;
      case "Reading.SaveSettings":
      case "Reading.SetLastMode":
      case "Reading.SetLastBook": return;
      case "Images.Status": return { hasKey: false, model: "test", baseUrl: "" };
      case "Images.Generate": return new Promise((resolve) => pendingImages.push({ resolve, input: args[0] }));
      case "Ai.Chat": return new Promise((resolve) => pendingChats.push({ resolve, input: args[0] }));
      case "Ai.Ask": return new Promise((resolve) => pendingAsks.push({ resolve, input: args[0] }));
      case "Ai.ForgetSession": return new Promise((resolve) => { resolveForget = resolve; });
      case "Ai.WarmUp":
      case "Ai.Cancel": return;
      case "Library.PickImage":
        if (failPick) throw new Error("模拟选图失败");
        if (deferredPick) return new Promise((resolve) => { resolvePick = resolve; });
        return null;
      default: throw new Error(`未声明的测试调用：${method}`);
    }
  },
};
let root = createRoot(document.getElementById("root"));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const frame = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(predicate, label) {
  const deadline = performance.now() + 15000;
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error(`等待失败：${label}`);
    await frame();
  }
}
const click = (selector) => {
  const node = document.querySelector(selector); assert(node, `找不到 ${selector}`);
  flushSync(() => node.click());
};
const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));
const count = (name) => calls.filter((call) => call.method === name).length;
const fill = (selector, value) => {
  const input = document.querySelector(selector); assert(input, `找不到 ${selector}`);
  const prototype = input.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  flushSync(() => {
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const targetVisible = (cfi, iframe, host) => {
  if (!iframe?.contentDocument?.body) return false;
  const range = new EpubCFI(cfi).toRange(iframe.contentDocument).getBoundingClientRect();
  const frame = iframe.getBoundingClientRect(), viewport = host.getBoundingClientRect();
  const x = frame.left + range.left * frame.width / iframe.clientWidth;
  const y = frame.top + range.top * frame.height / iframe.clientHeight;
  return x >= viewport.left - 1 && x <= viewport.right + 1 && y >= viewport.top - 1 && y <= viewport.bottom + 1;
};
const report = [];
const passed = (text) => { report.push(text); document.getElementById("results").textContent = JSON.stringify(report); };
let controller = null, cfi = null;
window.labTest = { get calls() { return calls; }, get editor() { return editor; }, get cfi() { return cfi; } };
window.addEventListener("bookdesk:book-progress", (e) => { cfi = e.detail.cfi; });
function mountLab(boardId = original.id) {
  flushSync(() => root.render(React.createElement("div", { style: { position: "relative", height: "100%" } },
    React.createElement(CanvasLab, {
      board: { id: boardId, name: original.name }, source: snapshot,
      controllerRef: (value) => { controller = value; },
      onExit() {}, onOpenLibrary() {}, onAddImage() {},
      onSaveError() {}, onReady(value) { editor = value; },
    }),
  )));
}
function unmount() {
  flushSync(() => root.unmount());
  root = createRoot(document.getElementById("root"));
  editor = null;
}
try {
  mountLab();
  await until(() => editor && document.querySelectorAll(".lab-card").length === 4, "四类卡片");
  assert(document.querySelectorAll('[aria-label="画布工具"]').length === 1 &&
    document.querySelector(".lab-tools"), "缺少统一画布工具栏");
  assert(!document.querySelector(".lab-bar"), "融合后仍有第二条实验顶栏");
  assert(editor.getCurrentTheme().colors[editor.getColorMode()].selectionStroke === "#2f6b52", "SDK 的绘制选框没有使用书桌主题");
  assert(editor.getCurrentPageShapes().filter((s) => s.type === "arrow").length === 1, "连线丢失");
  const image = document.querySelector(".lab-card img");
  await until(() => image?.complete && image.naturalWidth > 0, "本机图片");
  const bookId = "shape:bookdesk:book", noteId = "shape:bookdesk:note";
  const originalNodes = original.nodesJson, originalEdges = original.edgesJson;
  flushSync(() => editor.select(bookId, noteId));
  click('[data-lab-action="group"]');
  assert(editor.getShape(bookId).parentId === editor.getShape(noteId).parentId &&
    editor.getShape(editor.getShape(bookId).parentId)?.type === "group", "分组失败");
  click('[data-lab-action="undo"]');
  assert(editor.getShape(bookId).parentId === editor.getCurrentPageId(), "分组撤销失败");
  click('[data-lab-action="redo"]');
  assert(editor.getShape(editor.getShape(bookId).parentId)?.type === "group", "分组重做失败");
  passed("四类卡片、本机图片、连线、分组、撤销和重做");
  click('.lab-tools button[title="新建笔记卡"]');
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert(document.querySelector(".lab-card .card-edit textarea"), "新建笔记的原地编辑被画布焦点清除");
  const freshNote = editor.getSelectedShapeIds()[0];
  fill(".lab-card .card-edit textarea", "保留输入草稿");
  await frame();
  assert(document.querySelector(".lab-card .card-edit textarea")?.value === "保留输入草稿", "原地草稿丢失");
  click(".lab-card .card-edit .text-button");
  flushSync(() => editor.deleteShape(freshNote));
  passed("新建笔记持续原地编辑，焦点变化不清空草稿");
  deferredPick = true;
  click('[data-lab-legacy-id="person"] .character-avatar-button');
  await until(() => resolvePick, "人物选图请求");
  assert(await controller.flush(), "选图前保存副本");
  unmount(); mountLab(otherBoard.id);
  await until(() => editor && document.querySelectorAll(".lab-card").length === 4, "同 ID 形状的另一副本");
  resolvePick("images/late-avatar.png"); deferredPick = false;
  await frame();
  assert(!JSON.parse(editor.getShape("shape:bookdesk:person").props.dataJson).imageRelPath, "迟到头像污染另一画布同 ID 人物");
  unmount(); mountLab();
  await until(() => editor && document.querySelectorAll(".lab-card").length === 4, "恢复原副本");
  passed("迟到的人物选图不能修改另一画布的同 ID 卡片");

  // 通过真实书卡操作进入共享 EPUB 阅读器。
  click('[data-lab-legacy-id="book"] [data-lab-open]');
  await until(() => document.querySelector(".lab-reader iframe")?.contentDocument?.body?.textContent?.includes("第1段") && cfi &&
    document.querySelector(".lab-reader .page-button")?.disabled === false, "EPUB 就绪");
  const beforePage = cfi;
  click(".lab-reader .page-button:last-child");
  await until(() => cfi !== beforePage, "阅读区按钮翻页");
  click(".lab-reader .page-button:first-child");
  await until(() => cfi === beforePage, "阅读区按钮回到原页");
  let iframe = document.querySelector(".lab-reader iframe");
  const nextKey = new iframe.contentWindow.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
  iframe.contentDocument.body.dispatchEvent(nextKey);
  assert(nextKey.defaultPrevented, "阅读区方向键没有归阅读器处理");
  await until(() => cfi !== beforePage, "阅读区方向键翻页");
  let nextCfi = cfi;
  flushSync(() => { editor.markHistoryStoppingPoint(); editor.updateShape({ id: bookId, type: "bookdesk-book", x: 100 }); });
  click('[data-lab-action="undo"]');
  assert(cfi === nextCfi && document.querySelector(".lab-reader iframe") === iframe, "撤销重载阅读器或回退 CFI");
  assert(JSON.parse(editor.getShape(bookId).props.dataJson).cfi !== nextCfi, "翻页污染形状历史");
  passed("实际 EPUB 翻页、撤销后 CFI 与 iframe 保持");
  click('[data-workspace-tab="card"]');
  const hiddenKey = new iframe.contentWindow.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
  iframe.contentDocument.body.dispatchEvent(hiddenKey);
  await frame();
  assert(!hiddenKey.defaultPrevented && cfi === nextCfi, "隐藏阅读器仍处理翻页键");
  click(".lab-close-reader");
  click('[data-lab-legacy-id="book"] [data-lab-open]');
  assert(document.querySelector(".lab-reader iframe") === iframe && cfi === nextCfi, "收起重开替换了阅读器");
  const separator = document.querySelector(".lab-panel-resize");
  const readerHost = document.querySelector(".lab-reader .book-content"), epubOpens = count("Library.EpubURL");
  const originalWidth = Number(separator.getAttribute("aria-valuenow"));
  flushSync(() => separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })));
  assert(Number(separator.getAttribute("aria-valuenow")) === originalWidth + 20, "面板分隔条不能用键盘调宽");
  await until(() => document.querySelector(".lab-reader .epub-container").clientWidth === document.querySelector(".lab-reader .book-content").clientWidth, "调宽后 EPUB 排版");
  await new Promise((resolve) => setTimeout(resolve, 120));
  await until(() => targetVisible(nextCfi, document.querySelector(".lab-reader iframe"), readerHost), "调宽后原阅读目标可见");
  assert(document.querySelector(".lab-reader .book-content") === readerHost && count("Library.EpubURL") === epubOpens, "调宽重新挂载了阅读宿主");
  iframe = document.querySelector(".lab-reader iframe");
  nextCfi = cfi;
  passed("隐藏阅读不翻页，收起重开保留 iframe，调宽保留宿主与阅读目标");

  const pageDocument = iframe.contentDocument;
  const range = pageDocument.createRange();
  const paragraph = pageDocument.querySelector("p").firstChild;
  range.setStart(paragraph, 0); range.setEnd(paragraph, 14);
  const selectedText = range.toString();
  const selection = iframe.contentWindow.getSelection();
  selection.removeAllRanges(); selection.addRange(range);
  pageDocument.dispatchEvent(new iframe.contentWindow.MouseEvent("mouseup", { bubbles: true }));
  await until(() => document.querySelector(".lab-reader .selection-popover"), "EPUB 划选浮层");
  const generate = [...document.querySelectorAll(".lab-reader .selection-popover button")].find((b) => b.textContent.includes("生成卡片"));
  flushSync(() => generate.click());
  await until(() => editor.getCurrentPageShapes().some((s) => s.type === "bookdesk-note" && JSON.parse(s.props.dataJson).quote === selectedText), "划选生成独立引用卡");
  assert(count("Notes.SaveCard") === 0, "引用卡改写原笔记");
  assert(count("Notes.SaveHighlight") > 0, "明确的阅读划线操作没有沿用原服务");
  passed("真实书页划选与引用卡保留，引用只保存到副本");

  click('[data-lab-legacy-id="note"] [data-lab-open]');
  const input = document.querySelector('[data-lab-legacy-id="note"] textarea');
  input.focus();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  await frame(); assert(cfi === nextCfi, "笔记输入误翻页");
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  setValue.call(input, "副本笔记"); input.dispatchEvent(new Event("input", { bubbles: true }));
  click('[data-lab-action="commit"]');
  assert(JSON.parse(editor.getShape(noteId).props.dataJson).body === "副本笔记", "副本编辑失败");
  click('[data-lab-action="undo"]');
  assert(JSON.parse(editor.getShape(noteId).props.dataJson).body === "不能覆盖", "正文编辑不能撤销");
  click('[data-lab-action="redo"]');
  assert(JSON.parse(editor.getShape(noteId).props.dataJson).body === "副本笔记", "正文编辑不能重做");
  const previousPicture = editor.getShape("shape:bookdesk:image").props.dataJson;
  failPick = true;
  const beforePick = count("Library.PickImage");
  emit("bookdesk:lab-replace-image", { id: "shape:bookdesk:image" });
  await until(() => count("Library.PickImage") === beforePick + 1, "本机替换失败");
  await frame(); failPick = false;
  assert(editor.getShape("shape:bookdesk:image").props.dataJson === previousPicture, "替换失败损坏原图");
  flushSync(() => {
    const firstPage = editor.getCurrentPageId();
    editor.createPage({ id: "page:second", name: "第二页" });
    editor.setCurrentPage("page:second");
    editor.createShape({ id: "shape:second-page-note", type: "bookdesk-note", props: { w: 320, h: 240, dataJson: '{"body":"第二页内容"}', legacyId: "" } });
    editor.setCurrentPage(firstPage);
  });
  flushSync(() => { editor.markHistoryStoppingPoint(); editor.deleteShape("shape:bookdesk:person"); });
  assert(await controller.flush(), "副本保存失败");
  assert(original.nodesJson === originalNodes && original.edgesJson === originalEdges, "实验改写原布局");
  assert(!calls.some((c) => /^(Notes\.(SaveCard|DeleteCard)|Characters\.(Save|Delete))$/.test(c.method)), "副本改写业务实体");
  const saved = JSON.parse(labs.get(original.id).documentJson);
  assert(saved.reading["book-1"].cfi === nextCfi, "新 CFI 未保存");
  unmount(); mountLab();
  await until(() => editor, "保存后重开");
  assert(JSON.parse(editor.getShape(noteId).props.dataJson).body === "副本笔记", "重开丢失编辑");
  assert(!editor.getShape("shape:bookdesk:person"), "删除未持久化");
  passed("输入隔离、编辑删除只作用于副本、保存重开");

  failSave = true;
  flushSync(() => editor.updateShape({ id: noteId, type: "bookdesk-note", x: 999 }));
  assert(!(await controller.flush()), "失败保存被当成成功");
  await until(() => document.querySelector('[data-lab-action="retry"]'), "保存失败重试入口");
  failSave = false;
  assert(await controller.flush(), "保存重试失败");
  assert(JSON.parse(labs.get(original.id).documentJson).document.store[noteId].x === 999, "重试未保存最新改动");
  passed("保存失败可重试且保留最新内容");

  unmount();
  const valid = labs.get(original.id), writes = count("Board.SaveLab");
  labs.set(original.id, { ...valid, version: 2 });
  mountLab();
  await until(() => document.querySelector(".lab-error"), "未来版本错误");
  window.dispatchEvent(new Event("blur")); await frame();
  assert(count("Board.SaveLab") === writes, "未来版本被空白快照覆盖");
  unmount(); labs.set(original.id, valid); failLoad = true; mountLab();
  await until(() => document.querySelector(".lab-error"), "读取失败错误");
  assert(count("Board.SaveLab") === writes, "读取失败覆盖副本");
  unmount(); failLoad = false;
  passed("未来版本及读取失败不覆盖副本");

  // 模拟重启：原布局仍在旧位置，全局进度已由上次实验阅读保存到下一页。
  latestProgress = { bookId: "book-1", cfi: nextCfi, spineIndex: 0, percent: 0, chapter: "测试章", updatedAt: 1 };
  flushSync(() => root.render(React.createElement(App)));
  await until(() => document.querySelector(".react-flow"), "原画布加载");
  await until(() => document.querySelector(".react-flow .book-fullscreen")?.disabled === false, "重启后原书卡就绪");
  const restoredFrame = document.querySelector(".react-flow iframe");
  const targetRect = new EpubCFI(nextCfi).toRange(restoredFrame.contentDocument).getBoundingClientRect();
  const frameRect = restoredFrame.getBoundingClientRect();
  const hostRect = document.querySelector(".react-flow .epub-viewport").getBoundingClientRect();
  const targetX = frameRect.left + targetRect.left * frameRect.width / restoredFrame.clientWidth;
  const targetY = frameRect.top + targetRect.top * frameRect.height / restoredFrame.clientHeight;
  assert(targetX >= hostRect.left && targetX <= hostRect.right && targetY >= hostRect.top && targetY <= hostRect.bottom,
    "重启后实验中的最后阅读位置没有显示在原书卡可见页中");
  failOriginalSave = true;
  const entry = document.querySelector("[data-workspace-entry]");
  assert(entry, "开发入口缺失"); flushSync(() => entry.click());
  await until(() => document.querySelector(".toast.is-error"), "原保存失败提示");
  assert(document.querySelector(".react-flow") && !document.querySelector(".canvas-lab"), "未保存原画布就进入实验");
  failOriginalSave = false;
  click("[data-workspace-entry]");
  await until(() => document.querySelector('[data-lab-legacy-id="book"]'), "App 进入实验");
  assert(!document.querySelector(".react-flow"), "两套编辑器同时挂载");
  assert(!document.querySelector(".lab-standalone-chrome"), "App 内出现第二排顶栏");
  const pageSelect = document.querySelector(".workspace-pages");
  assert(pageSelect?.options.length === 2, "顶栏无法访问已有 SDK 页面");
  const firstPageId = pageSelect.value;
  flushSync(() => { pageSelect.value = "page:second"; pageSelect.dispatchEvent(new Event("change", { bubbles: true })); });
  assert(document.querySelector('[data-lab-shape-id="shape:second-page-note"]'), "第二页内容丢失");
  flushSync(() => { pageSelect.value = firstPageId; pageSelect.dispatchEvent(new Event("change", { bubbles: true })); });
  passed("统一顶栏访问保存的多页，没有重复顶栏");
  click('[data-lab-legacy-id="book"] [data-lab-open]');
  await until(() => document.querySelector(".lab-reader .book-fullscreen")?.disabled === false, "App 阅读区就绪");
  for (const width of [960, 1280, 1440]) {
    document.getElementById("root").style.width = `${width}px`;
    const expectedPanel = width === 960 ? 400 : width === 1280 ? 440 : 460;
    await until(() => Math.abs(document.querySelector(".lab-side").getBoundingClientRect().width - expectedPanel) < 2, `宽度 ${width} 右区`);
    const bounds = document.querySelector(".app").getBoundingClientRect();
    for (const selector of [".topbar", ".lab-tools", ".lab-selection-tools"]) {
      const element = document.querySelector(selector), rect = element.getBoundingClientRect();
      assert(element.scrollWidth <= element.clientWidth + 1 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1, `${width} 下 ${selector} 溢出`);
    }
    assert(document.querySelector(".lab-editor").clientWidth >= 400, `${width} 下画布过窄`);
  }
  document.getElementById("root").style.width = "1400px";
  await new Promise((resolve) => setTimeout(resolve, 160));
  await until(() => document.querySelector(".lab-reader iframe")?.contentDocument?.body, "窗口变化后阅读就绪");
  const appFrame = document.querySelector(".lab-reader iframe");
  const person = "shape:bookdesk:person";
  // 原人物已从副本删除；通过实际新增入口创建两个同名副本。
  flushSync(() => emit("bookdesk:add-character", { bookId: "book-1", name: "同名人物", openChat: true }));
  await until(() => document.querySelector(".chat-drawer h2")?.textContent.includes("同名人物"), "副本人物面板");
  fill(".chat-composer textarea", "第一个人物的问题");
  click(".chat-send");
  await until(() => pendingChats.length === 1, "第一个人物请求");
  const firstTarget = pendingChats[0].input.sessionKey;
  assert(firstTarget.startsWith(`lab:${original.id}:shape:`) && firstTarget !== "original-person", "副本使用了原人物会话");
  click('[data-workspace-tab="reading"]');
  assert(document.querySelector(".lab-reader iframe") === appFrame, "切回阅读重载 iframe");
  pendingChats[0].resolve({ ok: true, text: "人物一回复" });
  await until(() => document.querySelector(".chat-messages")?.textContent.includes("人物一回复"), "隐藏人物收到回复");
  assert(count("Ai.Chat") === 1 && count("Ai.Cancel") === 0, "切页签取消或重复了人物请求");
  click('[data-workspace-tab="companion"]');
  flushSync(() => emit("bookdesk:add-character", { bookId: "book-1", name: "同名人物", openChat: true }));
  await until(() => !document.querySelector(".chat-messages")?.textContent.includes("人物一回复"), "第二个人物隔离");
  fill(".chat-composer textarea", "第二个人物的问题"); click(".chat-send");
  await until(() => pendingChats.length === 2, "第二个人物请求");
  assert(pendingChats[1].input.sessionKey !== firstTarget, "同名人物共用会话");
  pendingChats[1].resolve({ ok: true, text: "人物二回复" });
  await until(() => document.querySelector(".chat-messages")?.textContent.includes("人物二回复"), "第二个人物回复");
  flushSync(() => emit("bookdesk:open-chat", { bookId: "book-1", name: "改名人物", sessionKey: firstTarget, isCopy: true }));
  await until(() => document.querySelector(".chat-messages")?.textContent.includes("人物一回复"), "改名后保留会话");
  assert(!document.querySelector(".chat-messages")?.textContent.includes("人物二回复"), "不同人物回复混入");
  click('.chat-drawer button[title="清除记忆"]'); click(".chat-clear-confirm");
  await until(() => count("Ai.ForgetSession") === 1, "清除副本记忆");
  assert(calls.find((c) => c.method === "Ai.ForgetSession").args[0] === firstTarget, "清除其他人物记忆");
  flushSync(() => emit("bookdesk:open-chat", { bookId: "book-1", name: "同名人物", sessionKey: pendingChats[1].input.sessionKey, isCopy: true }));
  await until(() => document.querySelector(".chat-messages")?.textContent.includes("人物二回复"), "清除期间切换人物");
  resolveForget();
  await frame();
  assert(document.querySelector(".chat-messages")?.textContent.includes("人物二回复"), "迟到的清除操作清空另一人物的对话");
  passed("960/1280/1440 布局无溢出，人物任务跨页签完成，同名、改名和清除隔离");
  flushSync(() => emit("bookdesk:ask-selection", { bookId: "book-1", selection: "需要解释的原文", mode: "explain" }));
  await until(() => pendingAsks.length === 1, "解释自动请求");
  click('[data-workspace-tab="card"]');
  pendingAsks[0].resolve({ ok: true, text: "解释回复" });
  await until(() => document.querySelector(".ask-drawer .chat-messages")?.textContent.includes("解释回复"), "隐藏问答收到回复");
  assert(count("Ai.Ask") === 1 && count("Ai.Cancel") === 0, "切页签取消或重发选区问答");
  click('[data-workspace-tab="companion"]');
  click(".ask-drawer .chat-detail");
  await until(() => pendingAsks.length === 2, "继续追问");
  assert(pendingAsks[1].input.detailed === true, "追问没有保留详细模式");
  click('.ask-drawer button[title="停止"]');
  await until(() => count("Ai.Cancel") === 1, "停止问答");
  assert(calls.find((c) => c.method === "Ai.Cancel").args[0] === pendingAsks[1].input.turnId, "停止了错误请求");
  pendingAsks[1].resolve({ ok: false, message: "已停止" });
  await until(() => !document.querySelector('.ask-drawer button[title="停止"]'), "停止后可继续操作");
  passed("选区问答跨页签保留任务，详细追问和停止仍有效");
  click(".lab-tools .lab-add");
  flushSync(() => [...document.querySelectorAll(".lab-add-menu button")].find((b) => b.textContent.includes("AI 生成图片")).click());
  fill(".imagegen-prompt", "本地模拟生成图片"); click(".imagegen-go");
  await until(() => pendingImages.length === 1, "图片任务");
  click('[data-workspace-tab="reading"]');
  const imageCount = document.querySelectorAll(".bookdesk-image").length;
  pendingImages[0].resolve({ relPath: "images/generated.png" });
  await until(() => document.querySelectorAll(".bookdesk-image").length === imageCount + 1, "隐藏图片任务落图");
  assert(document.querySelector('[data-workspace-tab="reading"]').getAttribute("aria-pressed") === "true", "图片完成打断当前阅读");
  assert(document.querySelector(".lab-reader iframe") === appFrame && count("Images.Generate") === 1, "图片任务重复或重载阅读器");
  passed("图片任务隐藏后完成一次落图，不打断当前阅读");
  click(".lab-tools .lab-add");
  flushSync(() => [...document.querySelectorAll(".lab-add-menu button")].find((b) => b.textContent.includes("AI 生成图片")).click());
  fill(".imagegen-prompt", "迟到的副本图片"); click(".imagegen-go");
  await until(() => pendingImages.length === 2, "第二个图片任务");
  click('[data-lab-action="exit"]');
  await until(() => document.querySelector(".react-flow"), "图片生成时返回原画布");
  const sourceImages = document.querySelectorAll(".react-flow .image-card").length;
  pendingImages[1].resolve({ relPath: "images/late-copy.png" });
  await until(() => document.querySelector(".imagegen-pending"), "迟到的图片保留待放置");
  assert(document.querySelectorAll(".react-flow .image-card").length === sourceImages, "副本图片任务污染原画布");
  click("[data-workspace-entry]");
  await until(() => document.querySelector('[data-lab-legacy-id="book"]'), "返回图片任务来源副本");
  click(".lab-tools .lab-add");
  flushSync(() => [...document.querySelectorAll(".lab-add-menu button")].find((b) => b.textContent.includes("AI 生成图片")).click());
  const beforePlacement = document.querySelectorAll(".bookdesk-image").length;
  click(".imagegen-pending button");
  await until(() => document.querySelectorAll(".bookdesk-image").length === beforePlacement + 1, "确认放置保留图片");
  assert(!document.querySelector(".imagegen-pending"), "图片结果未消费或重复放置");
  click('[data-lab-legacy-id="book"] [data-lab-open]');
  await until(() => document.querySelector(".lab-reader .book-fullscreen")?.disabled === false, "保留图片后恢复阅读");
  passed("生成中返回原画布不污染原图，结果保留并可确认放回副本");
  click(".lab-reader .book-fullscreen");
  await until(() => document.querySelector(".reader-overlay iframe"), "实验全屏阅读");
  click(".reader-overlay .reader-back");
  await until(() => !document.querySelector(".reader-overlay"), "返回实验");
  click('[data-lab-action="exit"]');
  await until(() => document.querySelector(".react-flow"), "返回原画布");
  assert(JSON.parse(original.nodesJson).some((n) => n.id === "person"), "副本删除影响原画布");
  passed("App 入口保存门槛、单编辑器、全屏进出、返回原布局");
  click("[data-workspace-entry]");
  await until(() => document.querySelector('[data-lab-legacy-id="book"]'), "删除前打开实验副本");
  flushSync(() => document.querySelector(".board-name").closest("button").click());
  click('.board-menu-row.is-active button[title="删除画布"]');
  failDelete = true;
  const beforeDeleteFailure = count("Board.SaveLab");
  click(".board-menu-confirm");
  await until(() => document.querySelector(".toast.is-error")?.textContent.includes("删除画布失败"), "实验中删除失败提示");
  window.dispatchEvent(new Event("blur"));
  await until(() => count("Board.SaveLab") > beforeDeleteFailure, "删除失败后副本恢复保存");
  assert(document.querySelector(".canvas-lab") && !sourceDeleted, "删除失败后实验丢失");
  failDelete = false;
  click('.board-menu-row.is-active button[title="删除画布"]');
  click(".board-menu-confirm");
  await until(() => document.querySelector(".react-flow") && document.querySelector(".board-name")?.textContent === otherBoard.name, "删除来源后切换其他画布");
  assert(!labs.has(original.id), "已删除副本被卸载保存复活");
  passed("实验中删除来源后可切换，副本不复活");
  const external = performance.getEntriesByType("resource").map((e) => e.name).filter((name) => /^https?:/.test(name) && new URL(name).origin !== location.origin);
  assert(external.length === 0, `开发资源请求了外部服务：${external.join(",")}`);
  passed("资源未请求外部 CDN 或同步服务");
  window.regression = { done: true, run, report };
} catch (error) {
  window.regression = { done: true, run, report, error: error?.stack ?? String(error) };
}
document.getElementById("results").textContent = JSON.stringify(window.regression, null, 2);
