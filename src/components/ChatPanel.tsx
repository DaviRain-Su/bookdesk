import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  ChevronRight,
  Eraser,
  MessageCircle,
  Plus,
  Send,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { Ai, Characters, Chat as ChatStore, events, type Character, type ChatSessionRow } from "../mygo";
import { readReadingContext } from "../lib/reading";
import { chatSessionKey } from "../lib/chatSession";
import { coverSrc, type LibraryBook } from "./LibraryDrawer";
import type { AskMode } from "./AskPanel";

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
  /** 抽屉整体开合，由 App 控制：列表和对话共用这一个抽屉。 */
  open: boolean;
  target: ChatTarget | null;
  /** 「新对话」要从书架选书。 */
  books: LibraryBook[];
  onClose: () => void;
  /** 从对话返回会话列表。 */
  onBack: () => void;
  /** 从会话列表或新对话进入某段对话，由 App 统一收口（关其它抽屉等）。 */
  onOpenTarget: (target: ChatTarget) => void;
  /** 会话列表里点开一段划线问答，由 App 打开问 AI 面板。 */
  onOpenAsk: (request: { bookId: string; bookTitle: string; mode: AskMode; selection: string }) => void;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** 会话列表里的相对时间：今天显示时刻，更早显示日期。 */
function formatChatTime(ms: number): string {
  if (!ms) return "";
  const date = new Date(ms);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const hhmm = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (sameDay) return hhmm;
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

/** sessionKey 还原会话身份：含冒号的是 bookId:name 兜底键，其余是人物卡 id。 */
function targetFromSession(row: {
  sessionKey: string;
  bookId: string;
  bookTitle: string;
  characterName: string;
}): ChatTarget {
  if (row.sessionKey.includes(":")) {
    return {
      characterId: null,
      bookId: row.bookId,
      bookTitle: row.bookTitle,
      name: row.characterName,
      description: "",
    };
  }
  return {
    characterId: row.sessionKey,
    bookId: row.bookId,
    bookTitle: row.bookTitle,
    name: row.characterName,
    description: "",
  };
}

/** 划线问答的会话键以 ask: 开头（和 AskPanel 的 sessionKeyFor 同一套）。 */
function isAskSession(sessionKey: string): boolean {
  return sessionKey.startsWith("ask:");
}

export default function ChatPanel({
  open,
  target,
  books,
  onClose,
  onBack,
  onOpenTarget,
  onOpenAsk,
}: Props) {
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

  // 对话中心：列表页 -> 选书页 -> 选人物页；target 非空时是聊天页。
  const [page, setPage] = useState<"sessions" | "books" | "characters">("sessions");
  const [sessions, setSessions] = useState<ChatSessionRow[] | null>(null);
  const [pickBook, setPickBook] = useState<LibraryBook | null>(null);
  const [characters, setCharacters] = useState<Character[] | null>(null);
  const clearConfirmTimer = () => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  };

  useEffect(() => () => clearConfirmTimer(), []);

  // 会话列表：抽屉打开且没有在对话里时拉一次；对话里有新落库后回列表也会重拉。
  useEffect(() => {
    if (!open || target) {
      setSessions(null);
      return;
    }
    setPage("sessions");
    setPickBook(null);
    setCharacters(null);
    let cancelled = false;
    ChatStore.sessions()
      .then((rows) => {
        if (!cancelled) setSessions(rows);
      })
      .catch(() => {
        if (!cancelled) setSessions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, target]);

  useEffect(() => {
    clearConfirmTimer();
    setConfirmClear(false);
    if (!target) return;
    const stream = streamsRef.current.get(key);
    setMessages([]);
    setInput("");
    setAllowFuture(false);
    setSending(Boolean(stream));
    setStreamKey(stream ? key : "");
    setStreamText(stream?.streamText ?? "");
    setToolStatus(stream?.toolStatus ?? "");
    setConfirmClear(false);
    // 历史从库里来：切人物、重启、换设备都以库为准。
    let cancelled = false;
    ChatStore.list(key)
      .then((rows) => {
        if (cancelled) return;
        setMessages(
          rows.map((row) => ({
            id: row.id,
            role: row.role === "user" ? "user" : "assistant",
            text: row.text,
          })),
        );
      })
      .catch(() => {});
    const focus = window.setTimeout(() => {
      if (!inputRef.current?.closest('[inert], [aria-hidden="true"]')) {
        inputRef.current?.focus({ preventScroll: true });
      }
    }, 220);
    // 面板打开时顺手把外部 Agent 拉起来，第一次提问少等几秒。
    void Ai.warmUp().catch(() => {});
    return () => {
      cancelled = true;
      window.clearTimeout(focus);
    };
    // 改人物复制体名字时不重置当前对话，仅随会话 key 或目标对象变化重新加载。
  }, [key, target]);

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

  /** 追加消息到当前会话；user/assistant 同时落库，error 只显示。 */
  const appendTo = (targetKey: string, message: ChatMessage, origin: ChatTarget) => {
    if (message.role !== "error") {
      void ChatStore.save({
        sessionKey: targetKey,
        bookId: origin.bookId,
        bookTitle: origin.bookTitle,
        characterName: origin.name,
        role: message.role,
        text: message.text,
        selection: null,
        mode: null,
      }).catch(() => {});
    }
    // 回复到达时用户可能已经切到别的人物，只更新对应的那段对话。
    setMessages((current) => (keyRef.current === targetKey ? [...current, message] : current));
  };

  const send = async () => {
    const question = input.trim();
    if (!question || !target || streamsRef.current.has(key) || clearingRef.current === key || !open) return;
    const sendKey = key;
    const sendTarget = target;
    const turnId = crypto.randomUUID();
    // 同步登记，连点或快捷键重复触发时第二个请求也进不来。
    streamsRef.current.set(sendKey, { turnId, streamText: "", toolStatus: "" });
    setStreamKey(sendKey);
    setStreamText("");
    setToolStatus("");
    appendTo(sendKey, { id: crypto.randomUUID(), role: "user", text: question }, sendTarget);
    setInput("");
    setSending(true);
    const context = readReadingContext(sendTarget.bookId);
    try {
      const reply = await Ai.chat({
        bookId: sendTarget.bookId,
        bookTitle: sendTarget.bookTitle,
        characterName: sendTarget.name,
        characterDescription: sendTarget.description || null,
        question,
        visibleText: context?.visibleText ?? "",
        chapterTitle: context?.chapterTitle ?? null,
        currentSpineIndex: context?.spineIndex ?? 0,
        allowFuture,
        turnId,
        sessionKey: chatSessionKey(sendKey, context?.spineIndex ?? 0, allowFuture),
      });
      appendTo(
        sendKey,
        {
          id: crypto.randomUUID(),
          role: reply.ok ? "assistant" : "error",
          text: reply.ok ? reply.text : reply.message,
        },
        sendTarget,
      );
    } catch (err) {
      appendTo(
        sendKey,
        { id: crypto.randomUUID(), role: "error", text: `请求失败：${errorText(err)}` },
        sendTarget,
      );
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
    const clearKey = key;
    clearingRef.current = clearKey;
    try {
      // ForgetSession 在 Go 侧同时清掉 Agent 记忆和落库历史。
      await Ai.forgetSession(clearKey).catch(() => {});
      if (keyRef.current === clearKey) {
        setMessages([]);
        setStreamText("");
        setToolStatus("");
      }
    } finally {
      if (clearingRef.current === clearKey) clearingRef.current = null;
    }
  };

  const openCharacters = (book: LibraryBook) => {
    setPickBook(book);
    setPage("characters");
    setCharacters(null);
    Characters.list(book.id)
      .then((list) => setCharacters(list))
      .catch(() => setCharacters([]));
  };

  const openSession = (row: ChatSessionRow) => {
    if (isAskSession(row.sessionKey)) {
      if (!row.selection) return;
      onOpenAsk({
        bookId: row.bookId,
        bookTitle: row.bookTitle,
        mode: (row.mode === "explain" || row.mode === "translate" ? row.mode : "ask") as AskMode,
        selection: row.selection,
      });
      return;
    }
    onOpenTarget(targetFromSession(row));
  };

  const openCharacter = (character: Character) => {
    const book = pickBook ?? books.find((item) => item.id === character.bookId);
    onOpenTarget({
      characterId: character.id,
      bookId: character.bookId,
      bookTitle: book?.title ?? "这本书",
      name: character.name,
      description: character.description ?? "",
    });
  };

  const streaming = sending && streamText.length > 0;
  const inChat = Boolean(target) && open;

  return (
    <>
      <div
        className={`drawer-backdrop ${open ? "is-open" : ""}`}
        onClick={onClose}
        aria-hidden
      />
      <aside
        className={`drawer chat-drawer ${open ? "is-open" : ""}`}
        aria-hidden={!open}
        inert={!open}
      >
        {inChat ? (
          <>
            <header className="drawer-head">
              <div className="chat-head-with-back">
                <button className="icon-button" onClick={onBack} title="回到会话列表">
                  <ArrowLeft size={17} />
                </button>
                <div>
                  <h2>和 {target?.name} 对话</h2>
                  <span className="drawer-sub">《{target?.bookTitle}》</span>
                </div>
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
                    disabled={sending}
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
                  <p>问问 {target?.name} 点什么。</p>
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
                disabled={sending}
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
                  disabled={!input.trim()}
                  title="发送"
                >
                  <Send size={14} />
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <header className="drawer-head">
              <div className="chat-head-with-back">
                {page === "sessions" ? (
                  <div>
                    <h2>对话</h2>
                    <span className="drawer-sub">和书里的人物、划线上的问答</span>
                  </div>
                ) : (
                  <>
                    <button
                      className="icon-button"
                      onClick={() => setPage(page === "characters" ? "books" : "sessions")}
                      title={page === "characters" ? "回到选书" : "回到会话列表"}
                    >
                      <ArrowLeft size={17} />
                    </button>
                    <div>
                      <h2>{page === "characters" ? "选一个人物" : "选一本书"}</h2>
                      <span className="drawer-sub">
                        {page === "characters" ? `《${pickBook?.title ?? ""}》` : "书架上挑一本"}
                      </span>
                    </div>
                  </>
                )}
              </div>
              <div className="drawer-actions">
                {page === "sessions" ? (
                  <button
                    className="icon-button"
                    title="开始新的对话"
                    onClick={() => setPage("books")}
                  >
                    <Plus size={17} />
                  </button>
                ) : null}
                <button className="icon-button" onClick={onClose} title="关闭">
                  <X size={17} />
                </button>
              </div>
            </header>

            <div className="chat-list">
              {page === "sessions" ? (
                sessions === null ? (
                  <div className="chat-list-empty">正在读取会话…</div>
                ) : sessions.length === 0 ? (
                  <div className="chat-list-empty">
                    <MessageCircle size={18} />
                    <p>还没有对话。</p>
                    <span>
                      在书里划选一个人名可以建人物卡；点右上角的「＋」从书架挑一本开始。
                    </span>
                  </div>
                ) : (
                  sessions.map((row) => {
                    const ask = isAskSession(row.sessionKey);
                    return (
                      <button
                        key={row.sessionKey}
                        className="chat-list-row"
                        onClick={() => openSession(row)}
                      >
                        <span className={`chat-list-kind ${ask ? "is-ask" : ""}`}>
                          {ask ? <Sparkles size={13} /> : <MessageCircle size={13} />}
                        </span>
                        <span className="chat-list-main">
                          <span className={`chat-list-title ${ask ? "is-ask" : ""}`}>
                            {row.characterName}
                            <span className="chat-list-book">《{row.bookTitle}》</span>
                          </span>
                          <span className="chat-list-preview">{row.lastText}</span>
                        </span>
                        <span className="chat-list-side">
                          <span className="chat-list-time">{formatChatTime(row.lastAt)}</span>
                          <ChevronRight size={14} />
                        </span>
                      </button>
                    );
                  })
                )
              ) : page === "books" ? (
                books.length === 0 ? (
                  <div className="chat-list-empty">
                    <p>书架还是空的。</p>
                    <span>先导入一本电子书，再从书里的人物开始对话。</span>
                  </div>
                ) : (
                  books.map((book) => {
                    const src = coverSrc(book);
                    return (
                      <button
                        key={book.id}
                        className="chat-list-row"
                        onClick={() => openCharacters(book)}
                      >
                        <span className="chat-list-cover">
                          {src ? (
                            <img src={src} alt="" draggable={false} />
                          ) : (
                            <BookOpen size={14} />
                          )}
                        </span>
                        <span className="chat-list-main">
                          <span className="chat-list-title">{book.title}</span>
                          <span className="chat-list-preview">{book.author || "未知作者"}</span>
                        </span>
                        <span className="chat-list-side">
                          <ChevronRight size={14} />
                        </span>
                      </button>
                    );
                  })
                )
              ) : characters === null ? (
                <div className="chat-list-empty">正在读取人物…</div>
              ) : characters.length === 0 ? (
                <div className="chat-list-empty">
                  <p>这本书还没有人物卡。</p>
                  <span>打开这本书，在正文里划选一个人名，点「人物」就能建一张。</span>
                </div>
              ) : (
                characters.map((character) => (
                  <button
                    key={character.id}
                    className="chat-list-row"
                    onClick={() => openCharacter(character)}
                  >
                    <span className="chat-list-main">
                      <span className="chat-list-title">{character.name}</span>
                      <span className="chat-list-preview">
                        {character.description || "没有备注"}
                      </span>
                    </span>
                    <span className="chat-list-side">
                      <ChevronRight size={14} />
                    </span>
                  </button>
                ))
              )}
            </div>
          </>
        )}
      </aside>
    </>
  );
}
