import { useEffect, useRef, useState } from "react";
import { Ai, events } from "../mygo";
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

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** 同一段文字复用同一个会话，追问时模型还记得上一轮。 */
export function sessionKeyFor(bookId: string, selection: string): string {
  let hash = 5381;
  for (let i = 0; i < selection.length; i += 1) {
    hash = ((hash << 5) + hash + selection.charCodeAt(i)) | 0;
  }
  return `ask:${bookId}:${(hash >>> 0).toString(36)}`;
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
  const autoSentRef = useRef("");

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
    streamRef.current = null;
    streamKeyRef.current = "";
    setSending(false);
    setStreamText("");
    setToolStatus("");
    if (!request) {
      autoSentRef.current = "";
      return;
    }
    setMessages(histories.get(requestKey) ?? []);
    setInput("");
    setAllowFuture(false);
    let focusTimer: number | undefined;
    if (request.mode === "ask") {
      autoSentRef.current = "";
      focusTimer = window.setTimeout(() => {
        if (!inputRef.current?.closest('[inert], [aria-hidden="true"]')) {
          inputRef.current?.focus({ preventScroll: true });
        }
      }, 220);
    }
    return () => {
      window.clearTimeout(focusTimer);
      const turnId = streamRef.current;
      streamRef.current = null;
      streamKeyRef.current = "";
      if (turnId) void Ai.cancel(turnId).catch(() => {});
    };
    // 相同的书、动作和选区不重置正在进行的请求。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, sending, streamText]);

  useEffect(() => {
    const stop = events.acpUpdate.on((payload) => {
      if (!streamRef.current || streamRef.current !== payload.turnId) return;
      if (streamKeyRef.current !== requestKeyRef.current) return;
      if (payload.kind === "text") {
        setStreamText((current) => current + payload.text);
        setToolStatus("");
      } else if (payload.kind === "tool") {
        setToolStatus(payload.text);
      }
    });
    return stop;
  }, []);

  const appendTo = (key: string, message: AskMessage) => {
    const next = [...(histories.get(key) ?? []), message];
    histories.set(key, next);
    if (requestKeyRef.current === key) {
      setMessages(next);
    }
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
    setStreamText("");
    setToolStatus("");
    // 开发模式会把效果跑两遍并取消第一次请求。问题已经写进记录时不要再加一条。
    const prior = histories.get(sendKey) ?? [];
    const last = prior[prior.length - 1];
    if (!(last?.role === "user" && last.text === question)) {
      appendTo(sendKey, { id: crypto.randomUUID(), role: "user", text: question });
    }
    setInput("");
    setSending(true);
    const context = readReadingContext(current.bookId);
    try {
      const reply = await Ai.ask({
        bookId: current.bookId,
        bookTitle: current.bookTitle,
        mode: current.mode,
        selection: current.selection,
        question,
        visibleText: context?.visibleText ?? "",
        chapterTitle: context?.chapterTitle ?? null,
        currentSpineIndex: context?.spineIndex ?? 0,
        allowFuture: allowFutureRef.current,
        detailed,
        turnId,
        sessionKey: sessionKeyFor(current.bookId, current.selection),
      });
      if (streamRef.current !== turnId || requestKeyRef.current !== sendKey) return;
      appendTo(sendKey, {
        id: crypto.randomUUID(),
        role: reply.ok ? "assistant" : "error",
        text: reply.ok ? reply.text : reply.message,
      });
    } catch (err) {
      if (streamRef.current !== turnId || requestKeyRef.current !== sendKey) return;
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

  // 解释和翻译点开就发；已经有回答时不再重发（气泡展开到侧栏时共用这份记录）。
  useEffect(() => {
    if (!request || request.mode === "ask") return;
    if (autoSentRef.current === requestKey) return;
    const prior = histories.get(requestKey) ?? [];
    if (prior.some((message) => message.role === "assistant")) {
      autoSentRef.current = requestKey;
      return;
    }
    autoSentRef.current = requestKey;
    void send(MODE_QUESTION[request.mode]);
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
