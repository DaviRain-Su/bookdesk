import { Languages, Lightbulb, Send, Sparkles, Square, X } from "lucide-react";
import {
  askScopeHint,
  DETAIL_QUESTION,
  MODE_LABEL,
  useAskSession,
  type AskMode,
  type AskRequest,
} from "../lib/useAskSession";

export type { AskMode, AskRequest };

interface Props {
  request: AskRequest | null;
  onClose: () => void;
}

const MODE_ICON = {
  ask: Sparkles,
  explain: Lightbulb,
  translate: Languages,
};

export default function AskPanel({ request, onClose }: Props) {
  const {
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
  } = useAskSession(request);

  const mode = request?.mode ?? "ask";
  const Icon = MODE_ICON[mode];
  const streaming = sending && streamText.length > 0;

  return (
    <>
      <div
        className={`drawer-backdrop ${request ? "is-open" : ""}`}
        onClick={onClose}
        aria-hidden
      />
      <aside
        className={`drawer ask-drawer ${request ? "is-open" : ""}`}
        aria-hidden={!request}
        inert={!request}
        aria-label="问 AI"
      >
        <header className="drawer-head">
          <div>
            <h2>
              <Icon size={16} />
              {MODE_LABEL[mode]}
            </h2>
            <span className="drawer-sub">{request ? `《${request.bookTitle}》` : ""}</span>
          </div>
          <div className="drawer-actions">
            <button className="icon-button" onClick={onClose} title="关闭">
              <X size={17} />
            </button>
          </div>
        </header>

        {request ? (
          <>
            <div className="ask-selection">
              <span className="ask-selection-label">选中的文字</span>
              <blockquote>{request.selection}</blockquote>
            </div>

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
              <p className="chat-scope-hint">{askScopeHint(allowFuture)}</p>
            </div>

            <div className="chat-messages" ref={listRef}>
              {messages.length === 0 && !sending ? (
                <div className="chat-empty">
                  <Sparkles size={18} />
                  <p>就这段文字问点什么。</p>
                  <span>后文不会发出去；模型仍可能记得名著的情节。</span>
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

            <div className="chat-detail-row">
              <button
                className="chat-detail"
                disabled={sending || mode === "translate" || !messages.some((message) => message.role === "assistant")}
                onClick={() => void send(DETAIL_QUESTION, true)}
              >
                再详细讲讲
              </button>
            </div>

            <div className="chat-composer">
              <textarea
                ref={inputRef}
                value={input}
                placeholder={mode === "ask" ? "问点什么，⌘↩ 发送" : "继续追问，⌘↩ 发送"}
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
        ) : null}
      </aside>
    </>
  );
}
