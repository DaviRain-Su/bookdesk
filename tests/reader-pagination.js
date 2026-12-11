// 真实渲染带绝对定位扉页与多章节的内存 EPUB，覆盖全屏单页、双页、竖排与画布书卡来回翻页回归。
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
const { default: CanvasBoard } = await import(/* @vite-ignore */ `${source}/components/CanvasBoard.tsx`);

const zip = new JSZip();
zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
zip.file(
  "META-INF/container.xml",
  `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
);
zip.file(
  "book.opf",
  `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:identifier id="id">pagination-regression</dc:identifier>
      <dc:title>分页回归测试</dc:title>
      <dc:language>zh</dc:language>
    </metadata>
    <manifest>
      <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
      <item id="css" href="style.css" media-type="text/css"/>
      <item id="ch0" href="title.xhtml" media-type="application/xhtml+xml"/>
      <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
      <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    </manifest>
    <spine>
      <itemref idref="ch0"/>
      <itemref idref="ch1"/>
      <itemref idref="ch2"/>
    </spine>
  </package>`,
);
zip.file(
  "style.css",
  `
  div.chubanshe {
    position: absolute;
    bottom: 12%;
    left: 0%;
    width: 100%;
    margin-left: 0%;
    margin-top: 2em;
    text-align: center;
    font-size: 1em;
  }
  div.juzhong {
    position: absolute;
    left: 50%;
    width: 80%;
    margin-left: -40%;
    text-align: center;
  }
  div.banner {
    width: 100vw;
    text-align: center;
  }
  div.vbanner {
    height: 100vh;
    text-align: center;
  }
  div.card-box {
    position: relative;
    margin-top: 1em;
  }
  span.badge {
    position: absolute;
    top: 0;
    right: 0;
  }
  `,
);
zip.file(
  "nav.xhtml",
  `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="title.xhtml">扉页</a></li><li><a href="ch1.xhtml">第一章</a></li><li><a href="ch2.xhtml">第二章</a></li></ol></nav></body></html>`,
);
zip.file(
  "title.xhtml",
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>扉页</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body><h1>穷查理分页测试</h1><div class="juzhong">居中小标题</div><div class="card-box"><span>相对定位容器</span><span class="badge">徽章</span></div><div class="chubanshe">中信出版社</div></body></html>`,
);
zip.file(
  "ch1.xhtml",
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body><h1>第一章 正文</h1><div class="banner">视口宽度测试条</div><div class="vbanner">视口高度测试条</div>${Array.from({ length: 42 }, (_, i) => `<p>第一章第${i + 1}段。${"用于验证多页章节向前与向后跨章翻页不会卡住或跳回首页。".repeat(5)}</p>`).join("")}</body></html>`,
);
zip.file(
  "ch2.xhtml",
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body><h1>第二章 后续</h1>${Array.from({ length: 24 }, (_, i) => `<p>第二章第${i + 1}段。${"进入第二章后按上一页应当准确回到第一章末页。".repeat(4)}</p>`).join("")}</body></html>`,
);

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

const root = createRoot(document.getElementById("root"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
async function until(predicate, label, timeoutMs = 10000) {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error(`等待失败：${label}`);
    await sleep(16);
  }
}

let latestProgress = null;
let mountKey = 0;
let mode = "reader";

window.addEventListener("bookdesk:book-progress", (event) => {
  latestProgress = event.detail;
});

function renderReader(settings, { remount = false, initialSpineIndex = 0 } = {}) {
  mode = "reader";
  if (remount) {
    mountKey += 1;
    latestProgress = null;
  }
  flushSync(() => root.render(
    React.createElement("div", { className: "app" },
      React.createElement("div", { className: "app-body", style: { position: "relative" } },
        React.createElement(ReaderView, {
          key: mountKey,
          book: { id: "pagination-book", title: "分页回归测试", author: null },
          settings: { ...DEFAULT_READER_SETTINGS, ...settings },
          initialCfi: null,
          initialSpineIndex,
          initialPercent: 0,
          initialReveal: null,
          onSettingsChange() {},
          onClose() {},
          onProgress(progress) { latestProgress = progress; },
          onOpenExcerpts() {},
          onOpenSearch() {},
        }),
      ),
    ),
  ));
}

function renderCard() {
  mode = "card";
  mountKey += 1;
  latestProgress = null;
  const props = {
    tool: "select",
    board: { id: "pagination-board", name: "分页画板" },
    initialNodes: [{
      id: "book-node",
      type: "book",
      selected: true,
      position: { x: 0, y: 0 },
      style: { width: 640 },
      data: { bookId: "pagination-book", title: "分页回归测试", spineIndex: 0, cfi: null },
    }],
    initialEdges: [],
    initialViewport: { x: 0, y: 0, zoom: 1 },
    hasStoredViewport: true,
    hasBooks: true,
    onAddBook() {},
    onOpenLibrary() {},
    onSaveError(message) { throw new Error(message); },
  };
  flushSync(() => root.render(
    React.createElement("div", { className: "app" },
      React.createElement("div", { className: "app-body", style: { position: "relative" } },
        React.createElement(CanvasBoard, props),
      ),
    ),
  ));
}

function scopeEl() {
  return mode === "reader"
    ? document.querySelector(".reader-overlay")
    : document.querySelector(".book-card");
}

function inspect() {
  const scope = scopeEl();
  if (!scope) return null;
  const container = scope.querySelector(".epub-container");
  const iframe = scope.querySelector("iframe");
  if (!container || !iframe || !iframe.contentDocument?.body) return null;
  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  const bodyCs = win.getComputedStyle(doc.body);
  return {
    doc,
    win,
    cw: container.clientWidth,
    ch: container.clientHeight,
    sl: container.scrollLeft,
    st: container.scrollTop,
    iw: iframe.clientWidth,
    ih: iframe.clientHeight,
    wm: win.getComputedStyle(doc.documentElement).writingMode,
    fontSize: bodyCs.fontSize,
    spine: latestProgress?.spineIndex ?? -1,
    cfi: latestProgress?.cfi ?? "",
  };
}

async function waitReady(label) {
  await until(() => {
    const s = inspect();
    return Boolean(s && s.cfi);
  }, label);
  await sleep(160);
  return inspect();
}

async function turnAndWait(dir, label) {
  const before = inspect();
  const buttons = scopeEl().querySelectorAll(".page-button");
  const button = dir === "prev" ? buttons[0] : buttons[buttons.length - 1];
  button.click();
  await until(() => {
    const cur = inspect();
    if (!cur) return false;
    return cur.cfi !== before.cfi || cur.sl !== before.sl || cur.st !== before.st;
  }, label);
  await sleep(160);
  return inspect();
}

const results = [];
async function check(name, run) {
  try { await run(); results.push({ name, ok: true }); }
  catch (error) { results.push({ name, ok: false, error: String(error) }); }
  document.getElementById("results").textContent = JSON.stringify(results, null, 2);
}

await check("全屏单页：绝对定位扉页不无限撑宽，保持单页且来回翻页对称", async () => {
  renderReader({ spread: false, vertical: false, fontSize: 22 }, { remount: true });
  const s1 = await waitReady("全屏单页就绪");
  await sleep(260);
  const s2 = inspect();
  assert(s1.iw === s1.cw && s2.iw === s2.cw, `扉页应当保持单页宽度，实际 ${s1.iw}/${s1.cw} -> ${s2.iw}/${s2.cw}`);

  const publisher = s2.doc.querySelector(".chubanshe");
  const pubRect = publisher.getBoundingClientRect();
  assert(pubRect.right > 0 && pubRect.left < s2.cw && pubRect.bottom > 0 && pubRect.top < s2.ch, "中信出版社未落在可见页内");

  const badge = s2.doc.querySelector(".badge");
  assert(s2.win.getComputedStyle(badge).position === "absolute", "容器内部的合法绝对定位被误伤");

  // 正向翻过扉页与第一章全部页，进入第二章
  const forward = [{ spine: s2.spine, sl: s2.sl }];
  let cur = s2;
  for (let i = 0; i < 25 && cur.spine < 2; i += 1) {
    cur = await turnAndWait("next", `单页正向第 ${i + 1} 步`);
    if (i === 0) {
      const ch1WidthBefore = cur.iw;
      await sleep(220);
      assert(inspect().iw === ch1WidthBefore, `含 100vw 的第一章发生撑宽漂移：${ch1WidthBefore} -> ${inspect().iw}`);
    }
    forward.push({ spine: cur.spine, sl: cur.sl });
  }
  assert(cur.spine === 2, `未翻入第二章，当前 spine=${cur.spine}`);
  assert(forward.length >= 4, `第一章应当有多页，实际步数=${forward.length}`);

  // 反向一路翻回扉页，核对每一步位置完全对称
  for (let i = forward.length - 2; i >= 0; i -= 1) {
    cur = await turnAndWait("prev", `单页反向回退到索引 ${i}`);
    const expected = forward[i];
    assert(
      cur.spine === expected.spine && cur.sl === expected.sl,
      `反向第 ${i} 步不对称：期望 (${expected.spine}, ${expected.sl})，实际 (${cur.spine}, ${cur.sl})`,
    );
  }
  await sleep(220);
  const settled = inspect();
  assert(settled.iw === settled.cw, `翻回扉页后发生撑宽漂移：${settled.iw}/${settled.cw}`);
});

await check("全屏双页：扉页不撑宽且跨章来回翻页正常", async () => {
  renderReader({ spread: true, vertical: false, fontSize: 20 }, { remount: true });
  const s1 = await waitReady("全屏双页就绪");
  await sleep(240);
  const s2 = inspect();
  assert(s1.iw === s1.cw && s2.iw === s2.cw, `双页扉页异常：${s1.iw}/${s1.cw} -> ${s2.iw}/${s2.cw}`);

  const ch1 = await turnAndWait("next", "双页翻入第一章");
  assert(ch1.spine === 1, `双页未进入第一章：spine=${ch1.spine}`);
  const backTitle = await turnAndWait("prev", "双页翻回扉页");
  assert(backTitle.spine === 0 && backTitle.iw === backTitle.cw, `双页翻回扉页异常：spine=${backTitle.spine} iw=${backTitle.iw}/${backTitle.cw}`);
});

await check("全屏竖排：扉页稳定，跨回上一章准确落在末页而非首页", async () => {
  renderReader({ spread: false, vertical: true, fontSize: 22 }, { remount: true });
  const s1 = await waitReady("全屏竖排就绪");
  await sleep(240);
  const s2 = inspect();
  assert(s2.wm === "vertical-rl", `未进入竖排模式：${s2.wm}`);
  assert(s1.ih === s1.ch && s2.ih === s2.ch, `竖排扉页异常撑高：${s1.ih}/${s1.ch} -> ${s2.ih}/${s2.ch}`);

  // 正向翻过扉页和第一章全部页，记录第一章末页的 scrollTop
  let cur = s2;
  let lastCh1Top = 0;
  for (let i = 0; i < 25 && cur.spine < 2; i += 1) {
    if (cur.spine === 1) lastCh1Top = cur.st;
    cur = await turnAndWait("next", `竖排正向第 ${i + 1} 步`);
    if (i === 0) {
      const ch1HeightBefore = cur.ih;
      await sleep(220);
      assert(inspect().ih === ch1HeightBefore, `含 100vh 的第一章发生撑高漂移：${ch1HeightBefore} -> ${inspect().ih}`);
    }
  }
  assert(cur.spine === 2, `竖排未翻入第二章：spine=${cur.spine}`);
  assert(lastCh1Top > 0, `竖排第一章应当有多页，lastCh1Top=${lastCh1Top}`);

  const backToCh1End = await turnAndWait("prev", "竖排跨回第一章末页");
  assert(backToCh1End.spine === 1, `竖排回退未回到第一章：spine=${backToCh1End.spine}`);
  assert(
    backToCh1End.st === lastCh1Top,
    `竖排跨回上一章应落在末页 scrollTop=${lastCh1Top}，实际 scrollTop=${backToCh1End.st}`,
  );
});

await check("中途切换横竖排与字号后，翻回先前读过的章节不倒退回旧缓存", async () => {
  renderReader({ spread: false, vertical: false, fontSize: 18 }, { remount: true });
  await waitReady("横排初始就绪");
  const ch1 = await turnAndWait("next", "横排进入第一章");
  assert(ch1.spine === 1 && ch1.wm === "horizontal-tb" && ch1.fontSize === "18px", "横排初始状态不符");

  renderReader({ spread: false, vertical: true, fontSize: 24 }, { remount: false });
  await until(() => {
    const s = inspect();
    return Boolean(s && s.wm === "vertical-rl" && s.fontSize === "24px");
  }, "切换为竖排 24px");
  await sleep(160);

  const backTitle = await turnAndWait("prev", "切换竖排后翻回已缓存扉页");
  assert(
    backTitle.spine === 0 && backTitle.wm === "vertical-rl" && backTitle.fontSize === "24px",
    `已缓存扉页未同步新设置：spine=${backTitle.spine} wm=${backTitle.wm} fs=${backTitle.fontSize}`,
  );

  renderReader({ spread: false, vertical: false, fontSize: 20 }, { remount: false });
  await until(() => {
    const s = inspect();
    return Boolean(s && s.wm === "horizontal-tb" && s.fontSize === "20px");
  }, "切回横排 20px");
  await sleep(160);

  const forwardCh1 = await turnAndWait("next", "切回横排后翻入已缓存第一章");
  assert(
    forwardCh1.spine === 1 && forwardCh1.wm === "horizontal-tb" && forwardCh1.fontSize === "20px",
    `已缓存第一章未同步横排设置：spine=${forwardCh1.spine} wm=${forwardCh1.wm} fs=${forwardCh1.fontSize}`,
  );
});

await check("全屏阅读体验：铺满/双页切换、左右侧翻页、滚轮翻页、章内页码、目录高亮与进度条跳转", async () => {
  let currentSettings = { ...DEFAULT_READER_SETTINGS, columnWidth: 960, spread: false, vertical: false, fontSize: 20 };
  const rerender = (patch = {}, remount = false) => {
    currentSettings = { ...currentSettings, ...patch };
    if (remount) {
      mountKey += 1;
      latestProgress = null;
    }
    mode = "reader";
    flushSync(() => root.render(
      React.createElement("div", { className: "app" },
        React.createElement("div", { className: "app-body", style: { position: "relative" } },
          React.createElement(ReaderView, {
            key: mountKey,
            book: { id: "pagination-book", title: "分页回归测试", author: null },
            settings: currentSettings,
            initialCfi: null,
            initialSpineIndex: 0,
            initialPercent: 0,
            initialReveal: null,
            onSettingsChange(nextPatch) { rerender(nextPatch, false); },
            onClose() {},
            onProgress(progress) { latestProgress = progress; },
            onOpenExcerpts() {},
            onOpenSearch() {},
          }),
        ),
      ),
    ));
  };

  rerender({}, true);
  await waitReady("体验测试全屏就绪");

  const overlay = document.querySelector(".reader-overlay");
  const pageEl = overlay.querySelector(".reader-page");
  assert(overlay.querySelectorAll(".page-button:not(:disabled)").length === 2, "底栏翻页按钮应保持恰好 2 个可用");

  const prevSide = overlay.querySelector(".reader-side-turn.is-prev");
  const nextSide = overlay.querySelector(".reader-side-turn.is-next");
  assert(prevSide && nextSide, "左右两侧翻页按钮未渲染");
  assert(prevSide.disabled, "扉页首页时左侧上一页按钮应禁用");
  assert(!nextSide.disabled, "扉页首页时右侧下一页按钮应可用");

  // 1. 铺满切换增大阅读区域宽度并可恢复
  const defaultWidth = pageEl.getBoundingClientRect().width;
  const fullBtn = overlay.querySelector('button[title="铺满窗口"]');
  assert(fullBtn, "顶栏缺少铺满窗口按钮");
  fullBtn.click();
  await until(() => overlay.classList.contains("is-full-width"), "切换为铺满模式");
  await sleep(160);
  const fullWidth = pageEl.getBoundingClientRect().width;
  assert(fullWidth > defaultWidth + 100, `铺满宽度未明显增大：${defaultWidth} -> ${fullWidth}`);

  const restoreBtn = overlay.querySelector('button[title="恢复栏宽"]');
  assert(restoreBtn, "铺满后按钮文案未切为恢复栏宽");
  restoreBtn.click();
  await until(() => !overlay.classList.contains("is-full-width"), "恢复栏宽");
  assert(currentSettings.columnWidth === 960, `恢复后栏宽应回到 960，实际 ${currentSettings.columnWidth}`);

  // 2. 双页快捷开关生效并激活中缝标记
  const spreadBtn = overlay.querySelector('button[title="双页对开"]');
  assert(spreadBtn, "顶栏缺少双页对开按钮");
  spreadBtn.click();
  await until(() => overlay.classList.contains("is-spread-active"), "双页对开未激活");
  overlay.querySelector('button[title="切换单页"]').click();
  await until(() => !overlay.classList.contains("is-spread"), "切回单页失败");
  await sleep(160);

  // 3. 右侧边缘按钮翻入第一章，校验章内页码与进度递增
  const beforeSide = inspect();
  nextSide.click();
  await until(() => {
    const cur = inspect();
    return Boolean(cur && cur.spine === 1 && cur.cfi !== beforeSide.cfi);
  }, "侧边按钮翻入第一章");
  await sleep(160);
  assert(!prevSide.disabled, "翻入第一章后左侧上一页按钮应恢复可用");

  const meta1 = overlay.querySelector(".reader-progress-meta")?.textContent ?? "";
  assert(/本章\s+1\s*\/\s*\d+\s*页/.test(meta1), `第一章第一页页码显示异常：${meta1}`);
  const percent1 = latestProgress?.percent ?? 0;

  // 4. 全屏阅读区域滚轮向下翻到第一章第二页，且章内进度平滑递增
  const ch1p1 = inspect();
  const mainEl = overlay.querySelector(".reader-main");
  mainEl.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, cancelable: true, bubbles: true }));
  await until(() => {
    const cur = inspect();
    return Boolean(cur && cur.spine === 1 && cur.sl > ch1p1.sl);
  }, "滚轮翻到第一章第二页");
  await sleep(160);
  const meta2 = overlay.querySelector(".reader-progress-meta")?.textContent ?? "";
  assert(/本章\s+2\s*\/\s*\d+\s*页/.test(meta2), `第一章第二页页码显示异常：${meta2}`);
  assert((latestProgress?.percent ?? 0) > percent1, `章内翻页后总进度应递增：${percent1} -> ${latestProgress?.percent}`);

  // 5. 打开目录浮层：当前章节高亮，且打开浮层时滚轮不再误翻正文
  const tocBtn = overlay.querySelector('button[title="目录与书签"]');
  assert(tocBtn, "顶栏缺少目录与书签按钮");
  tocBtn.click();
  await until(() => Boolean(overlay.querySelector(".toc-popover")), "打开目录浮层");
  const activeToc = overlay.querySelector(".toc-item.is-active")?.textContent?.trim();
  assert(activeToc === "第一章", `目录当前章高亮不符：${activeToc}`);
  const beforeBlockedWheel = inspect();
  await sleep(460);
  mainEl.dispatchEvent(new WheelEvent("wheel", { deltaY: 160, cancelable: true, bubbles: true }));
  await sleep(180);
  const afterBlockedWheel = inspect();
  assert(
    afterBlockedWheel.cfi === beforeBlockedWheel.cfi && afterBlockedWheel.sl === beforeBlockedWheel.sl,
    "目录打开时滚轮不应触发正文翻页",
  );
  overlay.querySelector('.toc-popover button[title="关闭"]').click();
  await until(() => !overlay.querySelector(".toc-popover"), "关闭目录浮层");

  // 6. 点击底部进度条右侧跳转至第二章，随后键盘左键仍能正常回退
  const bar = overlay.querySelector(".reader-progress-bar");
  const barRect = bar.getBoundingClientRect();
  bar.dispatchEvent(new MouseEvent("click", {
    clientX: barRect.left + barRect.width * 0.9,
    clientY: barRect.top + barRect.height / 2,
    bubbles: true,
  }));
  await until(() => inspect()?.spine === 2, "进度条跳转至第二章");
  await sleep(160);
  const atCh2 = inspect();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", cancelable: true, bubbles: true }));
  await until(() => {
    const cur = inspect();
    return Boolean(cur && cur.spine === 1 && cur.cfi !== atCh2.cfi);
  }, "进度条跳转后键盘左键应可正常翻回上一章");
});

await check("画布书卡：绝对定位扉页不撑宽、滚轮不误翻页且跨章来回翻页对称", async () => {
  renderCard();
  const s1 = await waitReady("书卡就绪");
  await sleep(240);
  const s2 = inspect();
  assert(s1.iw === s1.cw && s2.iw === s2.cw, `书卡扉页异常撑宽：${s1.iw}/${s1.cw} -> ${s2.iw}/${s2.cw}`);

  // 书卡模式不绑定滚轮翻页，滚轮交给画布缩放平移
  const cardReader = document.querySelector(".book-card .book-reader");
  cardReader.dispatchEvent(new WheelEvent("wheel", { deltaY: 160, cancelable: true, bubbles: true }));
  await sleep(200);
  const afterCardWheel = inspect();
  assert(afterCardWheel.spine === s2.spine && afterCardWheel.cfi === s2.cfi, "画布书卡不应因滚轮自动翻页");

  const ch1 = await turnAndWait("next", "书卡翻入第一章");
  assert(ch1.spine === 1, `书卡未翻入第一章：spine=${ch1.spine}`);
  const ch1p2 = await turnAndWait("next", "书卡翻到第一章第二页");
  assert(ch1p2.spine === 1 && ch1p2.sl === ch1p2.cw, `书卡第二页偏移异常：sl=${ch1p2.sl} cw=${ch1p2.cw}`);
  const backCh1p1 = await turnAndWait("prev", "书卡翻回第一章第一页");
  assert(backCh1p1.spine === 1 && backCh1p1.sl === 0, `书卡回退第一页异常：sl=${backCh1p1.sl}`);
  const backTitle = await turnAndWait("prev", "书卡翻回扉页");
  assert(backTitle.spine === 0 && backTitle.iw === backTitle.cw, `书卡翻回扉页异常：spine=${backTitle.spine} iw=${backTitle.iw}/${backTitle.cw}`);
});

flushSync(() => root.unmount());
URL.revokeObjectURL(url);
window.regression = { done: true, passed: results.filter((r) => r.ok).length, total: results.length, results };
document.getElementById("results").textContent = JSON.stringify(window.regression, null, 2);
