// 解释气泡：流式回答、追问、防剧透说明、存为卡片。不打开真实书，也不调用模型。
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import "../src/styles.css";

const listeners = new Map();
const cancelled = new Set();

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
    if (method === "Ai.WarmUp") return;
    if (method === "Ai.Cancel") {
      cancelled.add(args[0]);
      return;
    }
    if (method === "Ai.Ask") {
      const input = args[0];
      const text = String(input.question).includes("追问") ? "补充说明。" : "这是在说河。";
      const emit = (chunk) => {
        for (const listener of listeners.get("acp:update") ?? []) {
          listener({ turnId: input.turnId, kind: "text", text: chunk });
        }
      };
      emit(text.slice(0, 2));
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (cancelled.has(input.turnId)) {
        return { ok: false, text: "", message: "已停止。" };
      }
      emit(text.slice(2));
      return { ok: true, text, message: "" };
    }
    throw new Error(`未声明的测试调用：${method}`);
  },
};

const { default: ExplainPopover } = await import("../src/components/reader/ExplainPopover.tsx");

const session = {
  bookId: "book-a",
  bookTitle: "测试书",
  mode: "explain",
  selection: "河上有船",
  cfiRange: "epubcfi(/6/4)",
  x: 320,
  y: 80,
  flip: false,
  source: "测试书 · 第一章",
  location: {
    bookId: "book-a",
    cfi: "epubcfi(/6/4)",
    spineIndex: 0,
    href: "chapter.xhtml",
    pageLabel: "第一章",
    charOffset: null,
  },
};

let saved = null;
window.addEventListener("bookdesk:add-ai-card", (event) => {
  saved = event.detail;
});

function Host() {
  return React.createElement(
    "div",
    {
      className: "explain-host",
      style: { position: "relative", width: "640px", height: "520px" },
    },
    React.createElement(ExplainPopover, {
      session,
      onClose() {},
      async onSave(answer) {
        window.dispatchEvent(
          new CustomEvent("bookdesk:add-ai-card", {
            detail: { answer, quote: session.selection, mode: session.mode },
          }),
        );
      },
    }),
  );
}

const root = createRoot(document.getElementById("root"));
flushSync(() => {
  root.render(React.createElement(Host));
});

function waitFor(check, timeout = 4000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      let value = false;
      try {
        value = check();
      } catch (err) {
        reject(err);
        return;
      }
      if (value) {
        resolve(value);
        return;
      }
      if (Date.now() - start > timeout) {
        reject(new Error(`超时：${document.body.innerText.slice(0, 500)}`));
        return;
      }
      setTimeout(tick, 40);
    };
    tick();
  });
}

const results = { done: false, checks: [] };
try {
  await waitFor(() => document.body.innerText.includes("这是在说河"));
  results.checks.push("streamed");
  const hint = document.querySelector(".explain-scope")?.textContent ?? "";
  if (!hint.includes("后文不会发给模型") || !hint.includes("名著")) {
    throw new Error(`说明不对：${hint}`);
  }
  results.checks.push("hint");
  const quote = document.querySelector(".explain-quote")?.textContent ?? "";
  if (!quote.includes("河上有船")) throw new Error(`选区不见了：${quote}`);
  results.checks.push("quote");

  const input = document.querySelector("textarea");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (!input || !setter) throw new Error("没有追问输入框");
  setter.call(input, "再追问一句");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitFor(() => document.body.innerText.includes("补充说明"));
  results.checks.push("follow-up");

  const save = [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("存为卡片"),
  );
  if (!save || save.disabled) throw new Error("存为卡片不可用");
  save.click();
  await waitFor(() => {
    const answer = String(saved?.answer ?? "");
    return (
      answer.includes("答：这是在说河") &&
      answer.includes("问：再追问一句") &&
      answer.includes("答：补充说明")
    );
  });
  results.checks.push("save");
  results.ok = true;
} catch (err) {
  results.ok = false;
  results.error = String(err?.message ?? err);
}
results.done = true;
window.regression = results;
document.getElementById("results").textContent = JSON.stringify(results);
