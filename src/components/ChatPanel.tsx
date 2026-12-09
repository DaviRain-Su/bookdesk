import { useEffect, useRef, useState } from "react";
import { Eraser, MessageCircle, Send, Square, X } from "lucide-react";
import { Ai, events } from "../mygo";
import { readReadingContext } from "../lib/reading";
import { chatSessionKey } from "../lib/chatSession";

export interface ChatTarget {
  characterId: string | null;
  bookId: string;
  bookTitle: string;
  name: string;
  description: string;
  sessionKey?: string;
  isCopy?: boolean;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
}

interface ChatStream {
  turnId: string;
  streamText: string;
  toolStatus: string;
}

interface Props {
  target: ChatTarget | null;
  onClose: () => void;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export default function ChatPanel({ target, onClose }: Props) {
  const historyRef = useRef<Map<string, ChatMessage[]>>(new Map());
  const streamsRef = useRef<Map<string, ChatStream>>(new Map());
  const clearingRef = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  const key = target ? (target.sessionKey ?? target.characterId ?? `${target.bookId}:${target.name}`) : "";
  const keyRef = useRef(key); keyRef.current = key;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [allowFuture, setAllowFuture] = useState(false);
  const [sending, setSending] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [toolStatus, setToolStatus] = useState("");
  const [streamKey, setStreamKey] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  const clearConfirmTimer = () => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  };

  useEffect(() => () => clearConfirmTimer(), []);

  useEffect(() => {
    clearConfirmTimer();
    setConfirmClear(false);
    if (!target) return;
    const stream = streamsRef.current.get(key);
    setMessages(historyRef.current.get(key) ?? []);
    setInput("");
    setAllowFuture(false);
    setSending(Boolean(stream));
    setStreamKey(stream ? key : "");
    setStreamText(stream?.streamText ?? "");
    setToolStatus(stream?.toolStatus ?? "");
    setConfirmClear(false);
    const focus = window.setTimeout(() => {
      if (!inputRef.current?.closest('[inert], [aria-hidden="true"]')) {
        inputRef.current?.focus({ preventScroll: true });
      }
    }, 220);
    // 面板打开时顺手把外部 Agent 拉起来，第一次提问少等几秒。
    void Ai.warmUp().catch(() => {});
    return () => window.clearTimeout(focus);
    // Updating a copy's name must not reset its conversation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, sending, streamText]);

  useEffect(() => {
    const stop = events.acpUpdate.on((payload) => {
      let streamKey: string | undefined;
      let stream: ChatStream | undefined;
      for (const [candidateKey, candidate] of streamsRef.current) {
        if (candidate.turnId === payload.turnId) {
          streamKey = candidateKey;
          stream = candidate;
          break;
        }
      }
      if (!stream || streamKey === undefined) return;
      if (payload.kind === "text") {
        const next = { ...stream, streamText: stream.streamText + payload.text, toolStatus: "" };
        streamsRef.current.set(streamKey, next);
        if (keyRef.current === streamKey) {
          setStreamText(next.streamText);
          setToolStatus("");
        }
      } else if (payload.kind === "tool") {
        const next = { ...stream, toolStatus: payload.text };
        streamsRef.current.set(streamKey, next);
        if (keyRef.current === streamKey) setToolStatus(payload.text);
      }
    });
    return stop;
  }, []);

  const appendTo = (targetKey: string, message: ChatMessage) => {
    const next = [...(historyRef.current.get(targetKey) ?? []), message];
    historyRef.current.set(targetKey, next);
    // 回复到达时用户可能已经切到别的人物，只更新对应的那段对话。
    setMessages((current) => (keyRef.current === targetKey ? next : current));
  };

  const pushMessage = (message: ChatMessage) => appendTo(key, message);

  const send = async () => {
    const question = input.trim();
    if (!question || !target || streamsRef.current.has(key) || clearingRef.current === key) return;
    const sendKey = key;
    const turnId = crypto.randomUUID();
    // 同步登记，连点或快捷键重复触发时第二个请求也进不来。
    streamsRef.current.set(sendKey, { turnId, streamText: "", toolStatus: "" });
    setStreamKey(sendKey);
    setStreamText("");
    setToolStatus("");
    pushMessage({ id: crypto.randomUUID(), role: "user", text: question });
    setInput("");
    setSending(true);
    const context = readReadingContext(target.bookId);
    try {
      const reply = await Ai.chat({
        bookId: target.bookId,
        bookTitle: target.bookTitle,
        characterName: target.name,
        characterDescription: target.description || null,
        question,
        visibleText: context?.visibleText ?? "",
        chapterTitle: context?.chapterTitle ?? null,
        currentSpineIndex: context?.spineIndex ?? 0,
        allowFuture,
        turnId,
        sessionKey: chatSessionKey(sendKey, context?.spineIndex ?? 0, allowFuture),
      });
      appendTo(sendKey, {
        id: crypto.randomUUID(),
        role: reply.ok ? "assistant" : "error",
        text: reply.ok ? reply.text : reply.message,
      });
    } catch (err) {
      appendTo(sendKey, {
        id: crypto.randomUUID(),
        role: "error",
        text: `请求失败：${errorText(err)}`,
      });
    } finally {
      if (streamsRef.current.get(sendKey)?.turnId === turnId) {
        streamsRef.current.delete(sendKey);
        if (keyRef.current === sendKey) {
          setStreamKey("");
          setStreamText(""); setToolStatus(""); setSending(false);
        }
      }
    }
  };

  const stop = () => {
    const stream = streamsRef.current.get(key);
    if (stream) void Ai.cancel(stream.turnId).catch(() => {});
  };

  const clearMemory = async () => {
    // 最小且可靠的清除策略：本轮未结束时禁止清除，迟到回复仍能正常落回历史。
    if (!target || streamsRef.current.has(key) || clearingRef.current === key) return;
    if (!confirmClear) {
      setConfirmClear(true);
      clearConfirmTimer();
      confirmTimerRef.current = window.setTimeout(() => {
        confirmTimerRef.current = null;
        setConfirmClear(false);
      }, 4000);
      return;
    }
    clearConfirmTimer();
    setConfirmClear(false);
    clearingRef.current = key;
    try {
      await Ai.forgetSession(key).catch(() => {});
      historyRef.current.set(key, []);
      if (keyRef.current === key) {
        setMessages([]);
        setStreamText("");
        setToolStatus("");
      }
    } finally {
      clearingRef.current = null;
    }
  };

  const streaming = sending && streamText.length > 0;

  return (
    <>
      <div
        className={`drawer-backdrop ${target ? "is-open" : ""}`}
        onClick={onClose}
        aria-hidden
      />
      <aside
        className={`drawer chat-drawer ${target ? "is-open" : ""}`}
        aria-hidden={!target}
        inert={!target}
      >
        <header className="drawer-head">
          <div>
            <h2>{target ? `和 ${target.name} 对话` : "对话"}</h2>
            <span className="drawer-sub">
              {target ? `《${target.bookTitle}》` : "从人物卡打开"}
            </span>
          </div>
          <div className="drawer-actions">
            {confirmClear ? (
              <button
                className="chat-clear-confirm"
                onClick={() => void clearMemory()}
                disabled={sending}
              >
                确认清除
              </button>
            ) : (
              <button
                className="icon-button"
                onClick={() => void clearMemory()}
                disabled={!target || sending}
                title="清除记忆"
              >
                <Eraser size={16} />
              </button>
            )}
            <button className="icon-button" onClick={onClose} title="关闭">
              <X size={17} />
            </button>
          </div>
        </header>

        <div className="chat-scope">
          <label className="chat-scope-toggle">
            <input
              type="checkbox"
              checked={allowFuture}
              onChange={(event) => setAllowFuture(event.target.checked)}
              disabled={sending}
            />
            <span>允许后续章节</span>
          </label>
              <p className="chat-scope-hint">
                {allowFuture
                  ? "已允许：后面的章节也可能发给模型。"
                  : "后文不会发给模型。这只保证没把后面的文字发出去，挡不住模型记得的名著情节。"}
              </p>
        </div>

        <div className="chat-messages" ref={listRef}>
          {messages.length === 0 ? (
            <div className="chat-empty">
              <MessageCircle size={18} />
              <p>问问 {target?.name ?? "这个人物"} 点什么。</p>
              <span>回答只依据你已经读到的内容。</span>
            </div>
          ) : (
            messages.map((message) => (
              <div key={message.id} className={`chat-message is-${message.role}`}>
                {message.text}
              </div>
            ))
          )}
          {streaming ? (
            <div className="chat-message is-assistant is-streaming">{streamText}</div>
          ) : null}
          {sending && !streaming ? (
            <div className="chat-message is-pending">
              <span className="chat-dots">
                <i />
                <i />
                <i />
              </span>
              {toolStatus ? <span className="chat-tool-status">{toolStatus}</span> : null}
            </div>
          ) : null}
        </div>

        <div className="chat-composer">
          <textarea
            ref={inputRef}
            value={input}
            placeholder="写你的问题，⌘↩ 发送"
            rows={2}
            disabled={!target || sending}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void send();
              }
            }}
          />
          {sending ? (
            <button className="small-primary chat-send" onClick={stop} title="停止">
              <Square size={13} />
            </button>
          ) : (
            <button
              className="small-primary chat-send"
              onClick={() => void send()}
              disabled={!input.trim() || !target}
              title="发送"
            >
              <Send size={14} />
            </button>
          )}
        </div>
      </aside>
    </>
  );
}
