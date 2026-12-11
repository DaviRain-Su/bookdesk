// 用真实内存 EPUB 检查书页 CSP：外部图片被拦截，包内图片、CSS 和字体仍可使用。
// 外部图片服务需在 127.0.0.1:5174 为 /tracking.png（忽略 query）返回有效 PNG；
// 也可用 ?external=http://host:port 指定其他源。测试不访问真实书库或 AI。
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

const { default: ReaderView } = await import(/* @vite-ignore */ "/src/components/reader/ReaderView.tsx");
const externalOrigin = new URLSearchParams(location.search).get("external")
  ?? "http://127.0.0.1:5174";
const nonce = `${Date.now()}-${Math.random()}`;
const controlURL = `${externalOrigin}/tracking.png?control=${nonce}`;
const trackingURL = `${externalOrigin}/tracking.png?epub=${nonce}`;
// 2×3 绿色 PNG；外链和包内图片使用相同字节，排除图片格式差异。
const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAMAAACONC6zAAAAA1BMVEUiqlXTWl5MAAAAC0lEQVQI12NggAIAAAkAAWMqFg0AAAAASUVORK5CYII=";
// @tldraw 已随 Canvas Lab 移除，改用 epubjs 自带的示例字体。
const fontResponse = await fetch("/node_modules/epubjs/documentation/html/assets/fonts/WOFF2/TTF/SourceCodePro-Regular.ttf.woff2");
if (!fontResponse.ok) throw new Error(`测试字体读取失败：${fontResponse.status}`);
const fontBytes = await fontResponse.arrayBuffer();

const zip = new JSZip();
zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
zip.file("META-INF/container.xml", `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
zip.file("book.opf", `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">privacy-test</dc:identifier><dc:title>隐私测试</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/><item id="css" href="book.css" media-type="text/css"/><item id="image" href="image.png" media-type="image/png"/><item id="font" href="book.woff2" media-type="font/woff2"/></manifest><spine><itemref idref="chapter"/></spine></package>`);
zip.file("nav.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">隐私测试</a></li></ol></nav></body></html>`);
zip.file("book.css", `@font-face { font-family: "PrivacyTest"; src: url("book.woff2") format("woff2"); font-weight: 500; } #styled { color: rgb(18, 52, 86); } #internal-image { width: 12px; height: 18px; } #font-sample { font-family: "PrivacyTest"; font-weight: 500; }`);
zip.file("chapter.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>隐私测试</title><link rel="stylesheet" href="book.css"/></head><body><h1>EPUB 隐私测试</h1><div id="styled">包内样式已生效</div><img id="internal-image" src="image.png" alt="包内图片"/><img id="external-image" src="${trackingURL}" alt="外部跟踪图片"/><p id="font-sample">Packaged font loaded.</p></body></html>`);
zip.file("image.png", png, { base64: true });
zip.file("book.woff2", fontBytes);
const url = URL.createObjectURL(await zip.generateAsync({ type: "blob", mimeType: "application/epub+zip" }));

window.mygo = {
  on() { return () => {}; },
  async call(method) {
    if (method === "Library.EpubURL") return url;
    if (method === "Notes.ListHighlights" || method === "Characters.List" || method === "Reading.ListBookmarks" || method === "Reading.ListProgress" || method === "Library.ListBackups") return [];
    if (method === "Board.Save") return;
    if (method === "Fonts.List") return [{ family: "Songti SC" }];
    if (method === "Images.Status") return { hasKey: false, model: "", baseUrl: "" };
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
async function check(name, run) {
  try {
    const detail = await run();
    results.push({ name, ok: true, ...(detail ? { detail } : {}) });
  } catch (error) {
    results.push({ name, ok: false, error: String(error) });
  }
  document.getElementById("results").textContent = JSON.stringify(results, null, 2);
}
function loadControlImage() {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timer = setTimeout(() => reject(new Error("外部图片对照源超时")), 8000);
    image.onload = () => { clearTimeout(timer); resolve(image); };
    image.onerror = () => { clearTimeout(timer); reject(new Error("外部图片对照源未返回有效 PNG")); };
    image.src = controlURL;
  });
}

const root = createRoot(document.getElementById("root"));
try {
  await check("外部图片对照源可加载（排除假阴性）", async () => {
    const image = await loadControlImage();
    assert(image.naturalWidth === 2 && image.naturalHeight === 3,
      `对照图片尺寸异常：${image.naturalWidth}×${image.naturalHeight}`);
    return `${image.naturalWidth}×${image.naturalHeight}`;
  });

  flushSync(() => root.render(React.createElement(ReaderView, {
    book: { id: "book-privacy", title: "隐私测试", author: null },
    settings: DEFAULT_READER_SETTINGS, initialCfi: null, initialSpineIndex: 0,
    initialPercent: 0, initialReveal: null, onSettingsChange() {}, onClose() {},
    onProgress() {}, onOpenExcerpts() {}, onOpenSearch() {},
  })));
  const iframe = await until(() => {
    const candidate = document.querySelector(".reader-page iframe");
    try {
      return candidate?.contentDocument?.getElementById("external-image") ? candidate : null;
    } catch { return null; }
  }, "真实 EPUB 书页");
  const doc = iframe.contentDocument;

  await check("CSP 默认拒绝，仅放行书页所需 blob/data 资源", () => {
    const meta = Array.from(doc.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]'))
      .find((item) => item.content.includes("default-src"));
    assert(meta, "没有找到带 default-src 的书页 CSP");
    const directives = Object.fromEntries(meta.content.split(";").map((part) => {
      const [name, ...tokens] = part.trim().split(/\s+/);
      return [name, tokens];
    }));
    const required = {
      "default-src": ["'none'"],
      "script-src": ["'none'"],
      "object-src": ["'none'"],
      "frame-src": ["'none'"],
      "img-src": ["blob:", "data:"],
      "style-src": ["'unsafe-inline'", "blob:", "data:"],
      "font-src": ["blob:", "data:"],
    };
    for (const [name, tokens] of Object.entries(required)) {
      assert(directives[name], `缺少 ${name}`);
      for (const token of tokens) {
        assert(directives[name].includes(token), `${name} 缺少 ${token}：${meta.content}`);
      }
    }
    return meta.content;
  });

  await check("跨源跟踪图片被 CSP 拦截", async () => {
    const image = doc.getElementById("external-image");
    await until(() => image.complete, "外部图片处理结束");
    assert(image.naturalWidth === 0,
      `外部图片竟然加载成功：${image.naturalWidth}×${image.naturalHeight}`);
    assert(image.currentSrc.startsWith(trackingURL), "外部图片地址被意外改写");
    return `complete=${image.complete}, naturalWidth=${image.naturalWidth}`;
  });

  await check("包内图片以 blob/data URL 正常加载", async () => {
    const image = doc.getElementById("internal-image");
    await until(() => image.complete && image.naturalWidth > 0, "包内图片加载");
    assert(/^(blob|data):/.test(image.currentSrc), `包内图片未替换 URL：${image.currentSrc}`);
    assert(image.naturalWidth === 2 && image.naturalHeight === 3,
      `包内图片尺寸异常：${image.naturalWidth}×${image.naturalHeight}`);
    return `${image.currentSrc.slice(0, 30)}… ${image.naturalWidth}×${image.naturalHeight}`;
  });

  await check("包内 CSS 以 blob/data URL 加载并参与排版", async () => {
    const link = doc.querySelector('link[rel="stylesheet"]');
    assert(link && /^(blob|data):/.test(link.href), `包内 CSS 未替换 URL：${link?.href}`);
    const styled = doc.getElementById("styled");
    const image = doc.getElementById("internal-image");
    await until(() => getComputedStyle(styled).color === "rgb(18, 52, 86)"
      && getComputedStyle(image).width === "12px"
      && getComputedStyle(image).height === "18px", "包内 CSS 生效");
    return link.href.slice(0, 50);
  });

  await check("包内 @font-face 字体正常加载", async () => {
    const sample = doc.getElementById("font-sample");
    assert(getComputedStyle(sample).fontFamily.includes("PrivacyTest"), "包内字体未参与排版");
    const faces = await until(() => {
      const matches = Array.from(doc.fonts).filter((face) => face.family.replaceAll('"', "") === "PrivacyTest");
      return matches.length > 0 && matches.every((face) => face.status === "loaded") ? matches : null;
    }, "包内字体加载");
    assert(doc.fonts.check('500 16px "PrivacyTest"'), "字体加载后 check 仍为 false");
    return faces.map((face) => face.status).join(", ");
  });
} catch (error) {
  results.push({ name: "回归流程中断", ok: false, error: String(error) });
} finally {
  flushSync(() => root.unmount());
  URL.revokeObjectURL(url);
  window.regression = {
    done: true,
    passed: results.filter((result) => result.ok).length,
    total: results.length,
    results,
  };
  document.getElementById("results").textContent = JSON.stringify(window.regression, null, 2);
}
