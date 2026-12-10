// 真实 epub.js 分页：第 1 页的「可见文字」不能包含章末标记。
import ePub from "epubjs";
import JSZip from "jszip";
import { stabilizeRenditionPagination } from "../src/lib/epubLayout.ts";
import { visibleTextFromReader } from "../src/lib/visiblePage.ts";

// 无头浏览器不一定派发动画帧，epub.js 的分页队列会停住。
window.requestAnimationFrame = (callback) => window.setTimeout(() => callback(performance.now()), 16);
window.cancelAnimationFrame = (id) => window.clearTimeout(id);
window.addEventListener("unhandledrejection", (event) => {
  const results = { done: true, ok: false, error: String(event.reason) };
  window.regression = results;
  document.getElementById("results").textContent = JSON.stringify(results);
});

const endMarker = "MARKER_CHAPTER_END";
const startMarker = "MARKER_PAGE_START";
const paragraphs = [
  `<p>${startMarker} 这一页开头能看见。</p>`,
  ...Array.from({ length: 80 }, (_, i) => `<p>第${i + 2}段。${"这段正文用来把章节撑成很多页，不该整章都算作当前页。".repeat(4)}</p>`),
  `<p>${endMarker} 凶手其实是管家。</p>`,
];

const zip = new JSZip();
zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
zip.file(
  "META-INF/container.xml",
  `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
);
zip.file(
  "book.opf",
  `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">vis</dc:identifier><dc:title>可见页</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`,
);
zip.file(
  "c.xhtml",
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>可见页</title></head><body>${paragraphs.join("")}</body></html>`,
);
const data = await zip.generateAsync({ type: "arraybuffer" });
window.regression = { done: false, step: "zipped" };

try {

const host = document.getElementById("host");
const book = ePub(data);
window.regression = { done: false, step: "opening" };
const opened = await Promise.race([
  book.opened.then(() => "opened"),
  new Promise((resolve) => setTimeout(() => resolve("open-timeout"), 4000)),
]);
if (opened !== "opened") throw new Error(opened);
const rendition = book.renderTo(host, {
  width: "100%",
  height: "100%",
  flow: "paginated",
  spread: "none",
  allowScriptedContent: true,
});
stabilizeRenditionPagination(rendition);
window.regression = { done: false, step: "display" };
const displayed = await Promise.race([
  rendition.display().then(() => "displayed"),
  new Promise((resolve) => setTimeout(() => resolve("display-timeout"), 4000)),
]);
if (displayed !== "displayed") throw new Error(displayed);
window.regression = { done: false, step: "displayed" };
await new Promise((resolve) => setTimeout(resolve, 400));

const location = rendition.currentLocation();
const contents = rendition.getContents();
const text = visibleTextFromReader(location, contents, host);
const iframe = host.querySelector("iframe");
const innerWidth = iframe?.contentWindow?.innerWidth ?? 0;
const total = location?.start?.displayed?.total ?? location?.end?.displayed?.total ?? 0;
const results = {
  done: true,
  ok: false,
  innerWidth,
  hostWidth: host.clientWidth,
  pages: total,
  textLength: text.length,
  hasStart: text.includes(startMarker),
  hasEnd: text.includes(endMarker),
};
if (total < 2) {
  results.error = `章节没有分成多页：${total}`;
} else if (!results.hasStart) {
  results.error = `第一页没有页首标记：${text.slice(0, 120)}`;
} else if (results.hasEnd) {
  results.error = "第一页的可见文字包含了章末标记";
} else {
  results.ok = true;
}
if (results.ok) {
  host.style.width = "420px";
  host.style.height = "520px";
  host.replaceChildren();
  const spanMarker = "NEXT_PAGE_MARKER";
  const longBody = `<p>LONGSTART${"前".repeat(1800)}${spanMarker}${"后".repeat(400)}</p>`;
  const zip2 = new JSZip();
  zip2.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip2.file(
    "META-INF/container.xml",
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );
  zip2.file(
    "book.opf",
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">span</dc:identifier><dc:title>跨页</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`,
  );
  zip2.file(
    "c.xhtml",
    `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>跨页</title></head><body>${longBody}</body></html>`,
  );
  const book2 = ePub(await zip2.generateAsync({ type: "arraybuffer" }));
  const rendition2 = book2.renderTo(host, {
    width: "100%",
    height: "100%",
    flow: "paginated",
    spread: "none",
    allowScriptedContent: true,
  });
  stabilizeRenditionPagination(rendition2);
  await rendition2.display();
  const location2 = rendition2.currentLocation();
  const text2 = visibleTextFromReader(location2, rendition2.getContents(), host);
  const pages2 = location2?.start?.displayed?.total ?? 0;
  results.spanPages = pages2;
  results.spanLength = text2.length;
  results.spanHasStart = text2.includes("LONGSTART");
  results.spanHasNext = text2.includes(spanMarker);
  if (pages2 < 2 || !results.spanHasStart || results.spanHasNext) {
    results.ok = false;
    results.error = `跨页段落把下一页算进来了：pages=${pages2} start=${results.spanHasStart} next=${results.spanHasNext} len=${text2.length}`;
  }
}
window.regression = results;
document.getElementById("results").textContent = JSON.stringify(results);
} catch (err) {
  const results = { done: true, ok: false, error: String(err?.stack || err) };
  window.regression = results;
  document.getElementById("results").textContent = JSON.stringify(results);
}
