// 用真实 App 和两本内存 EPUB 验证全屏切换时的进度来源；不访问用户书库或 AI。
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import JSZip from "jszip";
import "../src/styles.css";
import { DEFAULT_READER_SETTINGS } from "../src/components/reader/settings";
import App from "../src/App";

const { EpubCFI } = await import("epubjs");

if (document.documentElement.clientWidth === 0) {
  window.requestAnimationFrame = (callback) => window.setTimeout(() => callback(performance.now()), 0);
  window.cancelAnimationFrame = (id) => window.clearTimeout(id);
}
window.addEventListener("unhandledrejection", (event) => {
  window.regression = { done: true, error: String(event.reason) };
  document.getElementById("results").textContent = JSON.stringify(window.regression);
});

async function epubURL(bookId, title) {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file("META-INF/container.xml", `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  zip.file("book.opf", `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${bookId}</dc:identifier><dc:title>${title}</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>`);
  zip.file("nav.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">${title}</a></li></ol></nav></body></html>`);
  zip.file("chapter.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1>${Array.from({ length: 250 }, (_, i) => `<p>第${i + 1}段。${`${title}用于检查阅读会话的正文。`.repeat(6)}</p>`).join("")}</body></html>`);
  return URL.createObjectURL(await zip.generateAsync({ type: "blob", mimeType: "application/epub+zip" }));
}

const urls = {
  "book-a": await epubURL("book-a", "会话书 A"),
  "book-b": await epubURL("book-b", "会话书 B"),
};
const nodes = ["book-a", "book-b"].map((bookId, index) => ({
  id: bookId,
  type: "book",
  position: { x: index * 700, y: 0 },
  data: { bookId, title: `会话书 ${bookId.at(-1).toUpperCase()}`, author: null },
  style: { width: 640 },
}));
const board = {
  id: "session-board",
  name: "阅读会话",
  viewportJson: '{"x":0,"y":0,"zoom":0.8}',
  nodesJson: JSON.stringify(nodes),
  edgesJson: "[]",
  updatedAt: 0,
};
const storedProgress = new Map();
let deferProgress = false;
const progressReads = [];
const latestByBook = new Map();
const fullscreenEvents = [];
window.addEventListener("bookdesk:book-progress", (event) => {
  const detail = event.detail;
  latestByBook.set(detail.bookId, detail.cfi);
  if (!detail.nodeId) fullscreenEvents.push(detail);
});

window.mygo = {
  on() { return () => {}; },
  async call(method, ...args) {
    switch (method) {
      case "Library.List":
        return ["book-a", "book-b"].map((id) => ({ id, title: `会话书 ${id.at(-1).toUpperCase()}`, author: null, coverRelPath: null, collection: null }));
      case "Library.EpubURL": return urls[args[0]];
      case "Notes.ListHighlights":
      case "Notes.ListCards":
      case "Reading.ListProgress":
      case "Reading.ListBookmarks":
      case "Library.ListBackups":
      case "Characters.List": return [];
      case "Board.List": return [{ ...board, folder: null }];
      case "Board.Load": return structuredClone(board);
      case "Board.Save": return;
      case "Reading.GetSettings": return { ...DEFAULT_READER_SETTINGS };
      case "Reading.GetState": return { lastMode: "desk", lastBookId: "" };
      case "Reading.GetProgress": {
        const bookId = args[0];
        if (deferProgress) {
          return new Promise((resolve) => progressReads.push({ bookId, resolve }));
        }
        return storedProgress.get(bookId) ?? null;
      }
      case "Reading.SaveProgress":
      case "Reading.SaveSettings":
      case "Reading.SetLastMode":
      case "Reading.SetLastBook": return;
      case "Fonts.List": return [{ family: "Songti SC" }, { family: "Kaiti SC" }];
      case "Images.Status": return { hasKey: false, model: "gpt-image-2.5-sunburst", baseUrl: "" };
      default: throw new Error(`未声明的测试调用：${method}`);
    }
  },
};

const root = createRoot(document.getElementById("root"));
const results = [];
const frame = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(predicate, label) {
  const deadline = performance.now() + 15000;
  while (true) {
    const value = predicate();
    if (value) return value;
    if (performance.now() > deadline) throw new Error(`等待失败：${label}`);
    await frame();
  }
}
function assert(condition, message) { if (!condition) throw new Error(message); }
function click(selector) {
  const element = document.querySelector(selector);
  assert(element, `找不到 ${selector}`);
  flushSync(() => element.click());
}
async function check(name, run) {
  try { await run(); results.push({ name, ok: true }); }
  catch (error) { results.push({ name, ok: false, error: String(error) }); }
  document.getElementById("results").textContent = JSON.stringify(results, null, 2);
}
const lastFullscreen = (bookId) => fullscreenEvents.filter((event) => event.bookId === bookId).at(-1);
function targetVisible(cfi, scope) {
  const iframe = scope?.querySelector("iframe");
  const host = scope?.querySelector(".epub-viewport") ?? scope;
  if (!iframe?.contentDocument?.body || !host) return false;
  try {
    const range = new EpubCFI(cfi).toRange(iframe.contentDocument).getBoundingClientRect();
    const frame = iframe.getBoundingClientRect();
    const viewport = host.getBoundingClientRect();
    const x = frame.left + range.left * frame.width / iframe.clientWidth;
    const y = frame.top + range.top * frame.height / iframe.clientHeight;
    return x >= viewport.left - 1 && x <= viewport.right + 1 && y >= viewport.top - 1 && y <= viewport.bottom + 1;
  } catch {
    return false;
  }
}

try {
  flushSync(() => root.render(React.createElement(App)));
  await until(() => document.querySelectorAll(".react-flow__node .page-button:not(:disabled)").length === 4 && latestByBook.has("book-a") && latestByBook.has("book-b"), "两本书卡就绪");
  const startA = latestByBook.get("book-a");
  for (let page = 0; page < 5; page += 1) {
    const previous = latestByBook.get("book-a");
    click('[data-id="book-a"] .page-button:last-child');
    await until(() => latestByBook.get("book-a") !== previous, `书卡翻到第 ${page + 2} 页`);
  }
  const latestA = latestByBook.get("book-a");

  await check("保存防抖期间打开全屏仍使用内存中的最新 CFI", async () => {
    storedProgress.set("book-a", { bookId: "book-a", cfi: startA, spineIndex: 0, percent: 0, chapter: "旧位置" });
    deferProgress = true;
    window.dispatchEvent(new CustomEvent("bookdesk:open-reader", { detail: { bookId: "book-a" } }));
    await until(() => progressReads.length === 1, "延迟读取旧进度");
    progressReads[0].resolve(storedProgress.get("book-a"));
    deferProgress = false;
    await until(() => targetVisible(latestA, document.querySelector(".reader-overlay")), "全屏显示最新 CFI 所在文字");
    assert(lastFullscreen("book-a")?.cfi !== startA, "全屏回退到数据库旧 CFI");
  });

  await check("全屏 A 换成 B 后，A 书卡同步且再次打开不回退", async () => {
    const before = latestByBook.get("book-a");
    click(".reader-overlay .page-button:last-child");
    await until(() => latestByBook.get("book-a") !== before, "全屏 A 继续翻页");
    const fullA = latestByBook.get("book-a");
    window.dispatchEvent(new CustomEvent("bookdesk:open-reader", { detail: { bookId: "book-b" } }));
    await until(() => lastFullscreen("book-b")?.cfi && document.querySelector(".reader-overlay .page-button:not(:disabled)"), "全屏切换到 B");
    await until(() => targetVisible(fullA, document.querySelector('[data-id="book-a"]')), "A 书卡显示全屏位置");
    click(".reader-overlay .reader-back");
    await until(() => !document.querySelector(".reader-overlay"), "从 B 返回书桌");
    click('[data-id="book-a"] .book-fullscreen');
    await until(() => targetVisible(fullA, document.querySelector(".reader-overlay")), "再次打开 A 保持最新位置");
  });

  await check("位置同步后，书卡主动翻页会重新接管进度", async () => {
    const exitA = latestByBook.get("book-a");
    click(".reader-overlay .reader-back");
    await until(() => !document.querySelector(".reader-overlay"), "再次返回书桌");
    await frame();
    click('[data-id="book-a"] .page-button:last-child');
    await until(() => latestByBook.get("book-a") !== exitA, "书卡主动翻到下一页");
    const manualA = latestByBook.get("book-a");
    click('[data-id="book-a"] .book-fullscreen');
    await until(() => targetVisible(manualA, document.querySelector(".reader-overlay")), "全屏使用书卡主动翻页位置");
  });
} catch (error) {
  results.push({ name: "回归流程中断", ok: false, error: String(error) });
} finally {
  if (!new URLSearchParams(location.search).has("hold")) {
    flushSync(() => root.unmount());
    Object.values(urls).forEach((url) => URL.revokeObjectURL(url));
  }
  window.regression = { done: true, passed: results.filter((result) => result.ok).length, total: results.length, results };
  document.getElementById("results").textContent = JSON.stringify(window.regression, null, 2);
}
