import { useEffect, useRef, useState } from "react";
import { Ai, Chat as ChatStore, events } from "../mygo";
import { readReadingContext } from "./reading";

export type AskMode = "ask" | "explain" | "translate";

export interface AskRequest {
  bookId: string;
  bookTitle: string;
  mode: AskMode;
  selection: string;
}

export interface AskMessage {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
}

export const MODE_LABEL: Record<AskMode, string> = {
  ask: "问 AI",
  explain: "解释",
  translate: "翻译",
};

const MODE_QUESTION: Record<AskMode, string> = {
  ask: "",
  explain: "解释这段文字",
  translate: "翻译这段文字",
};

/** 「再详细讲讲」固定发的问题；内置 API 这时会换更高的 effort。 */
export const DETAIL_QUESTION = "再讲详细一些，把关键的地方展开。";

const histories = new Map<string, AskMessage[]>();

/** 落库的定位信息：发送这一轮时的会话与出处。error 只显示不落库。 */
interface AskPersist {
  sessionKey: string;
  bookId: string;
  bookTitle: string;
  selection: string;
  mode: AskMode;
}

/** 会话列表里的标题：划线摘要（去掉多余空白，取前 24 字）。 */
function selectionTitle(selection: string): string {
  const text = selection.replace(/\s+/g, " ").trim();
  if (!text) return "划线问答";
  const chars = [...text];
  return chars.length > 24 ? `${chars.slice(0, 24).join("")}…` : text;
}

function persistAskMessage(persist: AskPersist, message: AskMessage) {
  if (message.role === "error") return;
  void ChatStore.save({
    sessionKey: persist.sessionKey,
    bookId: persist.bookId,
    bookTitle: persist.bookTitle,
    characterName: selectionTitle(persist.selection),
    role: message.role,
    text: message.text,
    selection: persist.selection,
    mode: persist.mode,
  }).catch(() => {});
}

/** 正在流出的一轮。气泡卸掉时只要标记保留，侧栏还能接上同一轮。 */
interface LiveTurn {
  turnId: string;
  text: string;
  toolStatus: string;
  allowFuture: boolean;
  retain: boolean;
}

const liveTurns = new Map<string, LiveTurn>();
const askViewListeners = new Set<() => void>();
let askStreamWired = false;

function publishAskViews() {
  for (const listener of askViewListeners) listener();
}

export function beginAskTurn(requestKey: string, turnId: string, allowFuture = false) {
  liveTurns.set(requestKey, { turnId, text: "", toolStatus: "", allowFuture, retain: false });
}

export function appendAskTurn(turnId: string, kind: "text" | "tool", text: string): boolean {
  let changed = false;
  for (const live of liveTurns.values()) {
    if (live.turnId !== turnId) continue;
    if (kind === "text") {
      live.text += text;
      live.toolStatus = "";
    } else {
      live.toolStatus = text;
    }
    changed = true;
  }
  return changed;
}

/** 没人接上的展开，过一会儿就取消，避免请求一直挂着。 */
export const unclaimedRetainMs = 2000;

/** 展开到侧栏前调用：这一轮不要在气泡卸载时取消。侧栏没接上就随后取消。 */
export function retainAskTurn(request: AskRequest) {
  const key = requestKeyFor(request);
  const live = liveTurns.get(key);
  if (!live) return;
  live.retain = true;
  const turnId = live.turnId;
  globalThis.setTimeout(() => {
    if (!expireUnclaimedRetain(key, turnId)) return;
    void Ai.cancel(turnId).catch(() => {});
    publishAskViews();
  }, unclaimedRetainMs);
}

/** 保留标记还在、没有视图接上时清掉这一轮。返回 true 表示调用方该取消请求。 */
export function expireUnclaimedRetain(requestKey: string, turnId: string): boolean {
  const live = liveTurns.get(requestKey);
  if (!live || live.turnId !== turnId || !live.retain) return false;
  liveTurns.delete(requestKey);
  return true;
}

export function readAskTurn(requestKey: string): LiveTurn | null {
  const live = liveTurns.get(requestKey);
  return live ? { ...live } : null;
}

/** 新的面板接上还在进行的一轮，并接下以后的取消责任。 */
export function adoptAskTurn(requestKey: string): LiveTurn | null {
  const live = liveTurns.get(requestKey);
  if (!live) return null;
  live.retain = false;
  return { ...live };
}

/**
 * 卸载时：没人要求保留，就取消并清掉；保留中的一轮留给下一个视图。
 * 返回 cancel 时调用方才去取消请求。
 */
export function releaseAskTurn(requestKey: string, turnId: string): "cancel" | "keep" {
  const live = liveTurns.get(requestKey);
  if (!live || live.turnId !== turnId) return "keep";
  if (live.retain) return "keep";
  liveTurns.delete(requestKey);
  return "cancel";
}

/** 这轮已经结束。只有还登记着的一轮才算数，避免取消之后的迟到回复写回记录。 */
export function finishAskTurn(requestKey: string, turnId: string): boolean {
  const live = liveTurns.get(requestKey);
  if (!live || live.turnId !== turnId) return false;
  liveTurns.delete(requestKey);
  return true;
}

function wireAskStream() {
  if (askStreamWired) return;
  askStreamWired = true;
  events.acpUpdate.on((payload) => {
    if (payload.kind !== "text" && payload.kind !== "tool") return;
    if (!appendAskTurn(payload.turnId, payload.kind, payload.text)) return;
    publishAskViews();
  });
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * 同一页、同一次「允许后续章节」开关下，同一段文字复用会话。
 * 翻回前面或关掉后文之后，不再沿用可能带过后面内容的那一轮。
 */
export function sessionKeyFor(
  bookId: string,
  selection: string,
  spineIndex: number,
  allowFuture: boolean,
): string {
  let hash = 5381;
  for (let i = 0; i < selection.length; i += 1) {
    hash = ((hash << 5) + hash + selection.charCodeAt(i)) | 0;
  }
  const spine = Number.isFinite(spineIndex) ? Math.max(0, Math.floor(spineIndex)) : 0;
  return `ask:${bookId}:${spine}:${allowFuture ? "future" : "here"}:${(hash >>> 0).toString(36)}`;
}

/** 追问改走问 AI。第一次解释/翻译，以及「再详细讲讲」，留在原来的模式。 */
export function outboundAskMode(mode: AskMode, question: string): AskMode {
  if (mode === "ask") return "ask";
  if (question === MODE_QUESTION[mode] || question === DETAIL_QUESTION) return mode;
  return "ask";
}

export function requestKeyFor(request: AskRequest): string {
  return `${request.bookId}:${request.mode}:${request.selection}`;
}

export function askScopeHint(allowFuture: boolean): string {
  if (allowFuture) {
    return "已允许：后面的章节也可能发给模型。";
  }
  return "后文不会发给模型。这只保证没把后面的文字发出去，挡不住模型记得的名著情节。";
}

/** 存成卡片时把这一轮问答按顺序写进正文。 */
export function formatAskTranscript(messages: Array<{ role: string; text: string }>): string {
  const lines: string[] = [];
  for (const message of messages) {
    if (message.role === "user") lines.push(`问：${message.text}`);
    else if (message.role === "assistant") lines.push(`答：${message.text}`);
  }
  return lines.join("\n\n");
}

export function useAskSession(request: AskRequest | null) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const streamRef = useRef<string | null>(null);
  const streamKeyRef = useRef("");
  // 取消在途的库历史回填；切走之后晚到的填充不许盖掉新会话。
  const cleanupLoadCancel = useRef<() => void>(() => {});

  const requestKey = request ? requestKeyFor(request) : "";
  const requestKeyRef = useRef(requestKey);
  requestKeyRef.current = requestKey;
  const requestRef = useRef(request);
  requestRef.current = request;

  const [messages, setMessages] = useState<AskMessage[]>([]);
  const [input, setInput] = useState("");
  const [allowFuture, setAllowFuture] = useState(false);
  const [sending, setSending] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [toolStatus, setToolStatus] = useState("");
  const allowFutureRef = useRef(allowFuture);
  allowFutureRef.current = allowFuture;

  useEffect(() => {
    wireAskStream();
  }, []);

  const syncView = () => {
    const key = requestKeyRef.current;
    if (!key) return;
    setMessages(histories.get(key) ?? []);
    const live = readAskTurn(key);
    if (live && streamRef.current === live.turnId) {
      setStreamText(live.text);
      setToolStatus(live.toolStatus);
      setSending(true);
      return;
    }
    if (streamRef.current && !live) {
      streamRef.current = null;
      streamKeyRef.current = "";
      setStreamText("");
      setToolStatus("");
      setSending(false);
    }
  };

  useEffect(() => {
    const live = request ? adoptAskTurn(requestKey) : null;
    if (live) {
      streamRef.current = live.turnId;
      streamKeyRef.current = requestKey;
      setStreamText(live.text);
      setToolStatus(live.toolStatus);
      setSending(true);
    } else {
      streamRef.current = null;
      streamKeyRef.current = "";
      setSending(false);
      setStreamText("");
      setToolStatus("");
    }
    if (!request) return;
    setMessages(histories.get(requestKey) ?? []);
    // 内存里还没有这段划线的历史时从库里回填：app 重启后历史以库为准，
    // 和人物对话同一套存储。会话键按打开时的阅读位置取；「允许后文」关着
    // 的一种没有时再试开着的一种——用户开过这个开关发过的那一轮也该恢复。
    if ((histories.get(requestKey) ?? []).length === 0) {
      const context = readReadingContext(request.bookId);
      const storedKey = (allowFuture: boolean) =>
        sessionKeyFor(
          request.bookId,
          request.selection,
          context?.spineIndex ?? 0,
          allowFuture,
        );
      const applyRows = (rows: Array<{ id: string; role: string; text: string }>) => {
        if (rows.length === 0) return false;
        if ((histories.get(requestKey) ?? []).length > 0) return false;
        histories.set(
          requestKey,
          rows.map((row) => ({
            id: row.id,
            role: row.role === "user" ? ("user" as const) : ("assistant" as const),
            text: row.text,
          })),
        );
        publishAskViews();
        return true;
      };
      let cancelled = false;
      void (async () => {
        try {
          const rows = await ChatStore.list(storedKey(false));
          if (cancelled || applyRows(rows)) return;
          const fallback = await ChatStore.list(storedKey(true));
          if (!cancelled) applyRows(fallback);
        } catch {
          /* 回填失败就当没有历史 */
        }
      })();
      cleanupLoadCancel.current = () => {
        cancelled = true;
      };
    }
    setInput("");
    if (!live) setAllowFuture(false);
    else setAllowFuture(live.allowFuture);
    let focusTimer: number | undefined;
    if (request.mode === "ask") {
      focusTimer = window.setTimeout(() => {
        if (!inputRef.current?.closest('[inert], [aria-hidden="true"]')) {
          inputRef.current?.focus({ preventScroll: true });
        }
      }, 220);
    }
    return () => {
      window.clearTimeout(focusTimer);
      cleanupLoadCancel.current();
      const turnId = streamRef.current;
      const key = streamKeyRef.current;
      streamRef.current = null;
      streamKeyRef.current = "";
      if (turnId && key && releaseAskTurn(key, turnId) === "cancel") {
        void Ai.cancel(turnId).catch(() => {});
      }
    };
    // 相同的书、动作和选区不重置正在进行的请求。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, sending, streamText]);

  useEffect(() => {
    const sync = () => syncView();
    askViewListeners.add(sync);
    sync();
    return () => {
      askViewListeners.delete(sync);
    };
  }, [requestKey]);

  const appendTo = (key: string, message: AskMessage, persist?: AskPersist) => {
    const next = [...(histories.get(key) ?? []), message];
    histories.set(key, next);
    publishAskViews();
    if (persist) persistAskMessage(persist, message);
  };

  const send = async (questionOverride?: string, detailed = false) => {
    const current = requestRef.current;
    if (!current || streamRef.current) return;
    const question = (questionOverride ?? input).trim();
    if (!question) return;
    const sendKey = requestKeyRef.current;
    const turnId = crypto.randomUUID();
    streamRef.current = turnId;
    streamKeyRef.current = sendKey;
    beginAskTurn(sendKey, turnId, allowFutureRef.current);
    setStreamText("");
    setToolStatus("");
    // 会话键带上阅读位置和是否允许后文：翻回去或关掉后文后，不再沿用可能
    // 带过后文内容的那一轮。落库也用这个键，和请求保持同一套。
    const context = readReadingContext(current.bookId);
    const persist: AskPersist = {
      sessionKey: sessionKeyFor(
        current.bookId,
        current.selection,
        context?.spineIndex ?? 0,
        allowFutureRef.current,
      ),
      bookId: current.bookId,
      bookTitle: current.bookTitle,
      selection: current.selection,
      mode: current.mode,
    };
    // 开发模式会把效果跑两遍并取消第一次请求。问题已经写进记录时不要再加一条。
    const prior = histories.get(sendKey) ?? [];
    const last = prior[prior.length - 1];
    if (!(last?.role === "user" && last.text === question)) {
      appendTo(sendKey, { id: crypto.randomUUID(), role: "user", text: question }, persist);
    }
    setInput("");
    setSending(true);
    try {
      const reply = await Ai.ask({
        bookId: current.bookId,
        bookTitle: current.bookTitle,
        mode: outboundAskMode(current.mode, question),
        selection: current.selection,
        question,
        visibleText: context?.visibleText ?? "",
        chapterTitle: context?.chapterTitle ?? null,
        currentSpineIndex: context?.spineIndex ?? 0,
        allowFuture: allowFutureRef.current,
        detailed,
        turnId,
        sessionKey: persist.sessionKey,
      });
      if (!finishAskTurn(sendKey, turnId)) return;
      const partial = reply.text.trim();
      appendTo(
        sendKey,
        {
          id: crypto.randomUUID(),
          role: reply.ok ? "assistant" : "error",
          text: reply.ok ? reply.text : partial ? `${partial}\n\n${reply.message}` : reply.message,
        },
        persist,
      );
    } catch (err) {
      if (!finishAskTurn(sendKey, turnId)) return;
      appendTo(sendKey, {
        id: crypto.randomUUID(),
        role: "error",
        text: `请求失败：${errorText(err)}`,
      });
    } finally {
      if (streamRef.current === turnId) {
        streamRef.current = null;
        streamKeyRef.current = "";
        setStreamText("");
        setToolStatus("");
        setSending(false);
      }
    }
  };

  // 解释和翻译点开就发。延迟到效果清理之后，避免开发模式把刚发出的请求立刻取消。
  // 已经有回答，或气泡展开时还有一轮没写完，就不再发。
  useEffect(() => {
    if (!request || request.mode === "ask") return;
    if (readAskTurn(requestKey)) return;
    const prior = histories.get(requestKey) ?? [];
    if (prior.some((message) => message.role === "assistant")) return;
    const timer = window.setTimeout(() => {
      void send(MODE_QUESTION[request.mode]);
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  useEffect(() => {
    if (request) void Ai.warmUp().catch(() => {});
  }, [request]);

  const stop = () => {
    if (streamRef.current) void Ai.cancel(streamRef.current).catch(() => {});
  };

  return {
    messages,
    input,
    setInput,
    allowFuture,
    setAllowFuture,
    sending,
    streamText,
    toolStatus,
    send,
    stop,
    listRef,
    inputRef,
  };
}
