// 真正渲染 ReaderView，检查阅读设置的字体确实写进了书页 iframe；不访问用户书库。
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import JSZip from "jszip";
import "../src/styles.css";
import { DEFAULT_READER_SETTINGS } from "../src/components/reader/settings";

// 嵌入式测试浏览器的面板收起时视口为零，不产生动画帧。
if (document.documentElement.clientWidth === 0) {
  window.requestAnimationFrame = (callback) => window.setTimeout(() => callback(performance.now()), 0);
  window.cancelAnimationFrame = (id) => window.clearTimeout(id);
}
window.addEventListener("unhandledrejection", (event) => {
  window.regression = { done: true, error: String(event.reason) };
  document.getElementById("results").textContent = JSON.stringify(window.regression);
});

const { default: ReaderView } = await import(/* @vite-ignore */ "/src/components/reader/ReaderView.tsx");

const zip = new JSZip();
zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
zip.file("META-INF/container.xml", `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
zip.file("book.opf", `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">font-test</dc:identifier><dc:title>字体测试</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>`);
zip.file("nav.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">字体测试</a></li></ol></nav></body></html>`);
zip.file("chapter.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>字体测试</title></head><body><h1>字体测试</h1>${Array.from({ length: 80 }, (_, i) => `<p>第${i + 1}段。这段正文用来检查阅读设置的字体有没有真正写进书页。</p>`).join("")}</body></html>`);
const url = URL.createObjectURL(await zip.generateAsync({ type: "blob", mimeType: "application/epub+zip" }));

window.mygo = {
  on() { return () => {}; },
  async call(method) {
    if (method === "Library.EpubURL") return url;
    if (method === "Notes.ListHighlights" || method === "Characters.List" || method === "Reading.ListBookmarks" || method === "Reading.ListProgress" || method === "Library.ListBackups") return [];
    if (method === "Board.Save") return;
    if (method === "Fonts.List") return [{ family: "Songti SC" }, { family: "Kaiti SC" }];
    if (method === "Images.Status") return { hasKey: false, model: "gpt-image-2.5-sunburst", baseUrl: "" };
    throw new Error(`未声明的测试调用：${method}`);
  },
};

const results = [];
const assert = (condition, message) => { if (!condition) throw new Error(message); };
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

function Scene({ fontFamily }) {
  const settings = { ...DEFAULT_READER_SETTINGS, fontFamily };
  return React.createElement(ReaderView, {
    book: { id: "book-font", title: "字体测试", author: null },
    settings, initialCfi: null, initialSpineIndex: 0,
    initialPercent: 0, initialReveal: null, onSettingsChange() {}, onClose() {},
    onProgress() {}, onOpenExcerpts() {}, onOpenSearch() {},
  });
}

const root = createRoot(document.getElementById("root"));

/** epub.js 把注册的 CSS 注入成 iframe 里的 <style id="epubjs-inserted-css-default">。 */
async function injectedCss(label) {
  const iframe = await until(() => document.querySelector(".reader-page iframe"), "书页 iframe");
  await until(() => {
    try {
      return Boolean(iframe.contentDocument?.getElementById("epubjs-inserted-css-default"));
    } catch { return false; }
  }, `${label} 的注入样式`);
  const css = iframe.contentDocument.getElementById("epubjs-inserted-css-default").textContent;
  const body = iframe.contentDocument.body;
  const computed = body ? getComputedStyle(body).fontFamily : "";
  return { css, computed };
}

// 顶层 await 的异常不会触发 unhandledrejection，用 try/finally 保证结果一定落盘。
try {
  flushSync(() => root.render(React.createElement(Scene, { fontFamily: "" })));
  const defaultCss = await injectedCss("默认字体");
  results.push({
    name: "默认时书页用宋体栈",
    ok: defaultCss.css.includes('"Songti SC"') && defaultCss.css.includes("serif"),
    detail: defaultCss.computed || defaultCss.css.slice(0, 120),
  });

  // 不卸载，直接换 settings：同时验证设置改动的实时生效路径。
  flushSync(() => root.render(React.createElement(Scene, { fontFamily: "Kaiti SC" })));
  const iframe = document.querySelector(".reader-page iframe");
  await until(() => {
    try {
      const el = iframe?.contentDocument?.getElementById("epubjs-inserted-css-default");
      return el && el.textContent.includes('"Kaiti SC"') ? el : null;
    } catch { return null; }
  }, "楷体样式写入");
  const body = iframe.contentDocument.body;
  const computed = body ? getComputedStyle(body).fontFamily : "";
  results.push({
    name: "选中的字体写进书页且宋体兜底",
    ok: computed.includes('"Kaiti SC"') && computed.includes('"Songti SC"'),
    detail: computed,
  });
} catch (error) {
  results.push({ name: "回归流程中断", ok: false, error: String(error) });
} finally {
  flushSync(() => root.unmount());
  URL.revokeObjectURL(url);
  window.regression = { done: true, passed: results.filter((r) => r.ok).length, total: results.length, results };
  document.getElementById("results").textContent = JSON.stringify(window.regression, null, 2);
}
