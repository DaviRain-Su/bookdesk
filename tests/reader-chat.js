// 全屏阅读里点「伴读」再点人物，右侧对话抽屉必须盖在书上面；使用内存 EPUB，不访问用户书库。
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import JSZip from "jszip";
import "../src/styles.css";
import { DEFAULT_READER_SETTINGS } from "../src/components/reader/settings";

if (document.documentElement.clientWidth === 0) {
  window.requestAnimationFrame = (callback) => window.setTimeout(() => callback(performance.now()), 0);
  window.cancelAnimationFrame = (id) => window.clearTimeout(id);
}
window.addEventListener("unhandledrejection", (event) => {
  window.regression = { done: true, error: String(event.reason) };
  document.getElementById("results").textContent = JSON.stringify(window.regression);
});

const source = new URLSearchParams(location.search).get("baseline")
  ? "/.mygo/qa/baseline/src" : "/src";
const { default: ReaderView } = await import(/* @vite-ignore */ `${source}/components/reader/ReaderView.tsx`);
const { default: ChatPanel } = await import(/* @vite-ignore */ `${source}/components/ChatPanel.tsx`);
const { default: LookupPanel } = await import(/* @vite-ignore */ `${source}/components/LookupPanel.tsx`);

const zip = new JSZip();
zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
zip.file("META-INF/container.xml", `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
zip.file("book.opf", `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">chat-test</dc:identifier><dc:title>伴读测试</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>`);
zip.file("nav.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">伴读测试</a></li></ol></nav></body></html>`);
zip.file("chapter.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>伴读测试</title></head><body><h1>伴读测试</h1>${Array.from({ length: 60 }, (_, i) => `<p>第${i + 1}段。这是用于检查伴读面板层级的正文内容。</p>`).join("")}</body></html>`);
const url = URL.createObjectURL(await zip.generateAsync({ type: "blob", mimeType: "application/epub+zip" }));

const character = {
  id: "char-1",
  bookId: "book-a",
  name: "测试人物",
  description: "人物简介",
  imageRelPath: null,
};
let chatCalls = 0;
window.mygo = {
  on() { return () => {}; },
  async call(method, ...args) {
    switch (method) {
      case "Library.EpubURL": return url;
      case "Notes.ListHighlights": return [];
      case "Reading.ListProgress":
      case "Reading.ListBookmarks":
      case "Library.ListBackups": return [];
      case "Characters.List": return [character];
      case "Chat.List":
      case "Chat.Sessions": return [];
      case "Chat.Save":
      case "Ai.WarmUp":
      case "Ai.Cancel": return;
      case "Ai.Chat":
      case "Ai.LookupWord":
        chatCalls += 1;
        return new Promise(() => {});
      case "Reading.SaveSettings":
      case "Reading.SetLastMode": return;
      case "Fonts.List":
        return [{ family: "Songti SC" }, { family: "Kaiti SC" }, { family: "PingFang SC" }];
      case "Images.Status":
        return { hasKey: false, model: "gpt-image-2.5-sunburst", baseUrl: "" };
      default: throw new Error(`未声明的测试调用：${method}`);
    }
  },
};

function Scene() {
  const [chatTarget, setChatTarget] = React.useState(null);
  const [lookup] = React.useState({ word: "example", sentence: "", bookTitle: "伴读测试" });
  React.useEffect(() => {
    const onChat = (event) => setChatTarget(event.detail ?? null);
    window.addEventListener("bookdesk:open-chat", onChat);
    return () => window.removeEventListener("bookdesk:open-chat", onChat);
  }, []);
  return React.createElement("div", { className: "app" },
    React.createElement("div", { className: "app-body" },
      React.createElement(ReaderView, {
        book: { id: "book-a", title: "伴读测试", author: null },
        settings: DEFAULT_READER_SETTINGS, initialCfi: null, initialSpineIndex: 0,
        initialPercent: 0, initialReveal: null, onSettingsChange() {}, onClose() {},
        onProgress() {}, onOpenExcerpts() {}, onOpenSearch() {},
      }),
      React.createElement(ChatPanel, {
        open: Boolean(chatTarget),
        target: chatTarget,
        books: [],
        onClose: () => setChatTarget(null),
        onBack: () => setChatTarget(null),
        onOpenTarget: (next) => setChatTarget(next),
        onOpenAsk() {},
      }),
      React.createElement(LookupPanel, { request: lookup, onClose() {} }),
    ),
  );
}

const root = createRoot(document.getElementById("root"));
const results = [];
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const frame = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(predicate, label) {
  const deadline = performance.now() + 15000;
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error(`等待失败：${label}`);
    await frame();
  }
}

/** 面板中心点必须命中它自己：被书页挡住时命中的会是书页 iframe。 */
function coversBook(panel, label) {
  const rect = panel.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const hit = document.elementFromPoint(x, y);
  const selector = `.${panel.className.trim().split(/\s+/)[0]}`;
  const inside = hit instanceof Element && Boolean(hit.closest(selector));
  const chain = [];
  let node = hit instanceof Element ? hit : null;
  while (node && chain.length < 4) {
    chain.push(`${node.tagName}.${String(node.className).slice(0, 40)}`);
    node = node.parentElement;
  }
  results.push({
    name: label,
    ok: inside,
    detail: inside ? "命中面板自身" : hit ? "命中 " + chain.join(" < ") : "中心点在视口外",
  });
  return inside;
}

// 内嵌浏览器的面板尺寸会动态变；先等视口稳定，再量命中。
async function stableViewport() {
  let last = `${window.innerWidth}x${window.innerHeight}`;
  for (let i = 0; i < 30; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const current = `${window.innerWidth}x${window.innerHeight}`;
    if (current === last) return;
    last = current;
  }
}

// 顶层 await 的异常不会触发 unhandledrejection，用 try/finally 保证结果一定落盘。
try {
  flushSync(() => root.render(React.createElement(Scene)));
  await until(() => document.querySelectorAll(".reader-overlay .page-button:not(:disabled)").length === 2, "全屏阅读就绪");
  await stableViewport();
  await frame();

  // 伴读人物弹层从顶栏垂下来，下半截落在书页上；顶栏毛玻璃困住它时就会被书页盖住。
  flushSync(() => document.querySelector('[title="伴读：和书里的人物对话"]').click());
  await until(() => document.querySelector(".reader-char-popover"), "人物弹层出现");
  await frame();
  coversBook(document.querySelector(".reader-char-popover"), "伴读人物弹层盖在书页上");

  // 点一个人物打开对话抽屉，它要盖在整本书上面。
  flushSync(() => document.querySelector(".reader-char-row").click());
  await until(() => document.querySelector(".chat-drawer.is-open"), "对话抽屉打开");
  const drawer = document.querySelector(".chat-drawer.is-open");
  await until(() => drawer.getBoundingClientRect().right <= window.innerWidth + 1, "对话抽屉滑入到位");
  await frame();
  coversBook(drawer, "全屏阅读里对话抽屉盖在书上");

  // 查词卡片也是全屏阅读的兄弟节点，同样不能被书页盖住。
  await until(() => document.querySelector(".lookup-panel"), "查词卡片出现");
  await frame();
  coversBook(document.querySelector(".lookup-panel"), "全屏阅读里查词卡片盖在书上");
} catch (error) {
  results.push({ name: "回归流程中断", ok: false, error: String(error) });
} finally {
  const hold = new URLSearchParams(location.search).has("hold");
  if (!hold) flushSync(() => root.unmount());
  URL.revokeObjectURL(url);
  window.regression = { done: true, passed: results.filter((r) => r.ok).length, total: results.length, results };
  document.getElementById("results").textContent = JSON.stringify(window.regression, null, 2);
}
