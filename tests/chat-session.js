// 在 Vite 中打开 /tests/chat-session.html；内存 mygo 手动控制回复，不访问真实 AI。
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import "../src/styles.css";

const listeners = new Map();
const calls = [];
const turns = [];
const storedMessages = new Map();
let deferForget = false;
let finishForget;
window.mygo = {
  on(name, listener) {
    const group = listeners.get(name) ?? new Set();
    listeners.set(name, group);
    group.add(listener);
    return () => group.delete(listener);
  },
  async call(method, ...args) {
    calls.push({ method, args });
    switch (method) {
      case "Ai.Chat":
        return new Promise((resolve, reject) => turns.push({ input: args[0], resolve, reject }));
      case "Ai.ForgetSession":
        if (deferForget) {
          return new Promise((resolve) => {
            finishForget = () => {
              storedMessages.delete(args[0]);
              resolve();
            };
          });
        }
        storedMessages.delete(args[0]);
        return;
      case "Chat.List":
        return [...(storedMessages.get(args[0]) ?? [])];
      case "Chat.Save": {
        const row = { id: crypto.randomUUID(), ...args[0], createdAt: Date.now() };
        const list = storedMessages.get(args[0].sessionKey) ?? [];
        list.push(row);
        storedMessages.set(args[0].sessionKey, list);
        return row;
      }
      case "Chat.Sessions":
        return [];
      case "Ai.Cancel":
      case "Ai.WarmUp": return;
      default: throw new Error(`未声明的测试调用：${method}`);
    }
  },
};

const { default: ChatPanel } = await import("../src/components/ChatPanel.tsx");
const root = createRoot(document.getElementById("root"));
const results = [];
const resultNode = document.getElementById("results");
const frame = () => new Promise((resolve) => setTimeout(resolve, 0));
const matching = (method) => calls.filter((call) => call.method === method);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function pass(name) {
  results.push({ name, ok: true });
  resultNode.textContent = JSON.stringify(results, null, 2);
}
async function until(predicate, label) {
  const deadline = performance.now() + 5000;
  do {
    if (predicate()) return;
    await frame();
  } while (performance.now() < deadline);
  throw new Error(`等待失败：${label}`);
}
function target(id) {
  return {
    characterId: `character-${id}`,
    bookId: "book-session",
    bookTitle: "并发会话测试书",
    name: `人物 ${id}`,
    description: "",
    sessionKey: `session-${id}`,
  };
}
function renderTarget(value) {
  flushSync(() => root.render(React.createElement(ChatPanel, {
    open: Boolean(value),
    target: value,
    books: [],
    onClose() {},
    onBack() {},
    onOpenTarget() {},
    onOpenAsk() {},
  })));
}
function textarea() {
  const element = document.querySelector(".chat-drawer textarea");
  assert(element, "找不到对话输入框");
  return element;
}
function typeQuestion(value) {
  const element = textarea();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  flushSync(() => {
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function click(selector) {
  const element = document.querySelector(selector);
  assert(element, `找不到 ${selector}`);
  flushSync(() => element.click());
}
function emit(turn, kind, text) {
  flushSync(() => {
    for (const listener of listeners.get("acp:update") ?? []) {
      listener({ turnId: turn.input.turnId, kind, text });
    }
  });
}
function streamText() {
  return document.querySelector(".chat-message.is-streaming")?.textContent ?? "";
}

window.addEventListener("unhandledrejection", (event) => {
  window.regression = { done: true, error: String(event.reason), results };
  resultNode.textContent = JSON.stringify(window.regression, null, 2);
});

const targetA = target("A");
const targetB = target("B");
try {
  renderTarget(targetA);
  await until(() => (listeners.get("acp:update")?.size ?? 0) === 1, "对话事件订阅");
  typeQuestion("A 的慢问题");

  // 同一批事件里连点两次；同步的按 key 登记必须挡住第二次。
  const sendButton = document.querySelector('.chat-send[title="发送"]');
  assert(sendButton, "找不到发送按钮");
  flushSync(() => {
    sendButton.click();
    sendButton.click();
  });
  await until(() => turns.length === 1, "A 请求发出");
  await frame();
  assert(turns.length === 1, `A 连点产生了 ${turns.length} 个请求`);
  assert(matching("Ai.Cancel").length === 0, "重复点击误触了停止");
  const turnA = turns[0];
  assert(turnA.input.sessionKey === "session-A\u001f0\u001fhere", "A 请求使用了错误的 session key");
  emit(turnA, "tool", "A 工具运行中");
  assert(document.querySelector(".chat-tool-status")?.textContent === "A 工具运行中", "A 工具状态未显示");

  renderTarget(targetB);
  await until(() => !textarea().disabled, "切到 B 后可以发送");
  assert(!document.querySelector(".chat-messages").textContent.includes("A 工具"), "A 工具状态泄漏到 B");
  typeQuestion("B 的问题");
  click('.chat-send[title="发送"]');
  await until(() => turns.length === 2, "B 请求发出");
  const turnB = turns[1];
  assert(turnB.input.sessionKey === "session-B\u001f0\u001fhere", "B 请求使用了错误的 session key");
  emit(turnB, "text", "B-流");

  renderTarget(targetA);
  await until(() => document.querySelector(".chat-tool-status")?.textContent === "A 工具运行中", "切回 A 恢复工具状态");
  assert(textarea().disabled, "切回 A 后丢失了 sending，允许重复提交");
  assert(document.querySelector('.chat-send[title="停止"]'), "A 在途时没有停止按钮");
  emit(turnA, "text", "A-1");
  assert(streamText() === "A-1", "A 流文本没有接着显示");

  renderTarget(targetB);
  await until(() => streamText() === "B-流", "切回 B 恢复流文本");
  assert(textarea().disabled, "B 的在途状态丢失");
  emit(turnA, "text", "A-2");
  await frame();
  assert(streamText() === "B-流", "后台 A 的流文本污染了 B");

  renderTarget(targetA);
  await until(() => streamText() === "A-1A-2", "后台 A 的流文本按 key 累积");
  assert(textarea().disabled, "后台流事件结束了 A 的 sending");
  click('.chat-send[title="停止"]');
  await until(() => matching("Ai.Cancel").length === 1, "停止 A 发出取消");
  assert(matching("Ai.Cancel")[0].args[0] === turnA.input.turnId, "停止打到了 B 或未知 turn");
  assert(turns.length === 2, "状态切换或停止产生了重复请求");
  pass("A/B 各自保留 sending、流文本和工具状态，连点不重复，停止命中当前 A");

  // A 的回复在 B 显示时才完成，不能清掉 B 的流或发送状态。
  renderTarget(targetB);
  await until(() => streamText() === "B-流", "停止 A 后返回 B");
  turnA.resolve({ ok: true, text: "A 的迟到回复" });
  await frame();
  assert(textarea().disabled, "A 的旧 finally 清掉了 B 的 sending");
  assert(streamText() === "B-流", "A 的旧 finally 清掉了 B 的流文本");

  const clearButton = document.querySelector('button[title="清除记忆"]');
  assert(clearButton?.disabled, "B 在途时清除记忆按钮没有禁用");
  flushSync(() => clearButton.click());
  await frame();
  assert(matching("Ai.ForgetSession").length === 0, "B 在途时仍然清除了记忆");
  assert(!document.querySelector(".chat-clear-confirm"), "B 在途时出现了清除确认");

  turnB.resolve({ ok: true, text: "B 的迟到回复" });
  await until(() => document.querySelector(".chat-messages").textContent.includes("B 的迟到回复"), "B 迟到回复落入历史");
  assert(!textarea().disabled, "B 完成后没有解除 sending");
  assert(matching("Ai.ForgetSession").length === 0, "迟到回复触发了意外清除");
  pass("A 的迟到完成不影响 B；在途清除被禁止，B 的迟到回复正常保留");

  renderTarget(targetA);
  await until(() => document.querySelector(".chat-messages").textContent.includes("A 的迟到回复"), "A 历史在切换后保留");
  assert(!textarea().disabled, "A 完成后仍显示 sending");
  renderTarget(targetB);
  await until(() => document.querySelector(".chat-messages").textContent.includes("B 的迟到回复"), "返回已完成 B");
  click('button[title="清除记忆"]');
  click(".chat-clear-confirm");
  await until(() => matching("Ai.ForgetSession").length === 1, "完成后允许清除 B");
  assert(matching("Ai.ForgetSession")[0].args[0] === "session-B", "清除命中了错误 session");
  await until(() => !document.querySelector(".chat-messages").textContent.includes("B 的迟到回复"), "确认后清空 B 历史");
  pass("请求完成后仍可只清除当前会话");

  typeQuestion("清除期间不能抢发");
  deferForget = true;
  click('button[title="清除记忆"]');
  click(".chat-clear-confirm");
  await until(() => matching("Ai.ForgetSession").length === 2, "延迟清除开始");
  click('.chat-send[title="发送"]');
  assert(turns.length === 2, "清除等待期间抢发了新请求");
  finishForget();
  await frame();
  click('.chat-send[title="发送"]');
  await until(() => turns.length === 3, "清除完成后允许新请求");
  turns[2].resolve({ ok: true, text: "完成" });
  pass("清除等待期间禁止抢发，完成后恢复发送");
} catch (error) {
  results.push({ name: "并发会话回归流程中断", ok: false, error: String(error) });
} finally {
  flushSync(() => root.unmount());
  window.regression = {
    done: true,
    passed: results.filter((result) => result.ok).length,
    total: results.length,
    results,
  };
  resultNode.textContent = JSON.stringify(window.regression, null, 2);
}
