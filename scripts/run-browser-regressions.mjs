#!/usr/bin/env node
import { spawn } from "node:child_process";
import process from "node:process";

const ALL_PAGES = [
  "browser-regression.html",
  "chat-session.html",
  "diagram-card.html",
  "explain-popover.html",
  "reader-chat.html",
  "reader-font.html",
  "reader-keyboard.html",
  "reader-pagination.html",
  "reader-privacy.html",
  "reader-session.html",
  "visible-page.html",
];

function parseArgs(argv) {
  let baseUrl = "";
  let timeoutMs = 45000;
  let only = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base-url" && argv[i + 1]) {
      baseUrl = argv[++i].replace(/\/$/, "");
    } else if (arg === "--timeout" && argv[i + 1]) {
      timeoutMs = Math.max(5000, Number(argv[++i]) || 45000);
    } else if (arg === "--only" && argv[i + 1]) {
      only = new Set(
        argv[++i]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );
    }
  }
  const pages = only ? ALL_PAGES.filter((p) => only.has(p) || only.has(p.replace(/\.html$/, ""))) : ALL_PAGES;
  return { baseUrl, timeoutMs, pages };
}

async function waitForHttp(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status < 500) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`等待服务就绪超时：${url}`);
}

function startBackground(cmd, args) {
  const child = spawn(cmd, args, {
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let tail = "";
  const append = (chunk) => {
    tail = (tail + chunk.toString()).slice(-2000);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  return {
    child,
    getTail: () => tail,
    stop() {
      if (child.killed || child.exitCode !== null) return;
      try {
        if (process.platform !== "win32" && child.pid) {
          process.kill(-child.pid, "SIGTERM");
        } else {
          child.kill("SIGTERM");
        }
      } catch {
        /* 进程已退出 */
      }
    },
  };
}

function evaluateRegression(snapshot) {
  if (!snapshot) {
    return { ok: false, reason: "页面未上报回归结果" };
  }
  if (snapshot.kind === "test-done") {
    return snapshot.value === "PASS"
      ? { ok: true, summary: "ALL PASS" }
      : { ok: false, reason: snapshot.resultsText || `状态=${snapshot.value}` };
  }
  const reg = snapshot.regression;
  if (!reg || typeof reg !== "object") {
    return { ok: false, reason: "window.regression 格式无效" };
  }
  if (reg.error) {
    return { ok: false, reason: String(reg.error) };
  }
  if (reg.ok === false) {
    return { ok: false, reason: reg.error || "ok === false" };
  }
  if (typeof reg.passed === "number" && typeof reg.total === "number") {
    if (reg.total === 0 || reg.passed < reg.total) {
      const failed = Array.isArray(reg.results)
        ? reg.results.filter((r) => !r.ok).map((r) => `${r.name}: ${r.error ?? "failed"}`)
        : [];
      return {
        ok: false,
        reason: `${reg.passed}/${reg.total} 通过${failed.length ? ` (${failed.join("; ")})` : ""}`,
      };
    }
    return { ok: true, summary: `${reg.passed}/${reg.total} 通过` };
  }
  if (Array.isArray(reg.checks)) {
    return { ok: true, summary: `${reg.checks.length} 项检查通过` };
  }
  return { ok: true, summary: "PASS" };
}

async function main() {
  const { baseUrl: providedBaseUrl, timeoutMs, pages } = parseArgs(process.argv.slice(2));
  if (pages.length === 0) {
    console.error("没有匹配的回归页面。");
    process.exit(2);
  }

  let playwright;
  try {
    playwright = await import("playwright");
  } catch {
    console.error(
      "未找到 playwright 包。请先临时安装后运行：\n" +
        "  npm install --no-save playwright && npx playwright install chromium\n" +
        "  bun run test:browser",
    );
    process.exit(1);
  }

  const procs = [];
  const baseUrl = providedBaseUrl || "http://127.0.0.1:5173";
  try {
    if (!providedBaseUrl) {
      const trackingProc = startBackground("bun", ["tests/serve-tracking.ts"]);
      procs.push(trackingProc);
      const viteProc = startBackground("bun", ["run", "dev:web", "--", "--host", "127.0.0.1"]);
      procs.push(viteProc);
      try {
        await Promise.all([
          waitForHttp("http://127.0.0.1:5174/tracking.png", 15000),
          waitForHttp(`${baseUrl}/tests/browser-regression.html`, 25000),
        ]);
      } catch (err) {
        console.error(String(err));
        for (const p of procs) {
          const tail = p.getTail().trim();
          if (tail) console.error(tail);
        }
        process.exit(1);
      }
    }

    const browser = await playwright.chromium.launch({ headless: true });
    let failures = 0;
    try {
      for (const pageName of pages) {
        const start = Date.now();
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        const pageErrors = [];
        page.on("pageerror", (err) => pageErrors.push(err.message));

        try {
          await page.goto(`${baseUrl}/tests/${pageName}`, {
            waitUntil: "domcontentloaded",
            timeout: timeoutMs,
          });
          await page.waitForFunction(
            () =>
              window.regression?.done === true ||
              window.__TEST_DONE === "PASS" ||
              window.__TEST_DONE === "FAIL",
            undefined,
            { timeout: timeoutMs },
          );
          const snapshot = await page.evaluate(() => {
            if (window.__TEST_DONE === "PASS" || window.__TEST_DONE === "FAIL") {
              return {
                kind: "test-done",
                value: window.__TEST_DONE,
                resultsText: document.getElementById("results")?.textContent ?? "",
              };
            }
            return { kind: "regression", regression: window.regression };
          });
          const verdict = evaluateRegression(snapshot);
          const ms = Date.now() - start;
          if (verdict.ok) {
            console.log(`PASS ${pageName} (${verdict.summary}, ${ms}ms)`);
          } else {
            failures += 1;
            console.error(`FAIL ${pageName} (${ms}ms): ${verdict.reason}`);
            if (pageErrors.length > 0) {
              console.error(`  pageerror: ${pageErrors.join(" | ")}`);
            }
          }
        } catch (err) {
          failures += 1;
          const ms = Date.now() - start;
          const resultsText = await page
            .evaluate(() => document.getElementById("results")?.textContent ?? "")
            .catch(() => "");
          console.error(
            `FAIL ${pageName} (${ms}ms): ${err instanceof Error ? err.message : String(err)}`,
          );
          if (resultsText) console.error(`  #results: ${resultsText.slice(0, 400)}`);
          if (pageErrors.length > 0) console.error(`  pageerror: ${pageErrors.join(" | ")}`);
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }

    console.log(`\n浏览器回归汇总：${pages.length - failures}/${pages.length} 通过`);
    if (failures > 0) process.exit(1);
  } finally {
    for (const p of procs) p.stop();
  }
}

await main();
