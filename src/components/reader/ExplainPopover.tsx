import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PanelRight, PenTool, Send, Square, StickyNote, X } from "lucide-react";
import {
  askScopeHint,
  DETAIL_QUESTION,
  formatAskTranscript,
  MODE_LABEL,
  retainAskTurn,
  useAskSession,
  type AskMode,
  type AskRequest,
} from "../../lib/useAskSession";
import { clampExplainPopover } from "../../lib/popover";
import { emitBookdesk } from "../../lib/events";
import {
  generateDiagramWithCheck,
  isDiagramCancelled,
  type DiagramScript,
} from "../../lib/diagram";
import DiagramPlayer from "../diagram/DiagramPlayer";
import type { ExplainSession } from "./useEpubReader";

interface Props {
  session: ExplainSession;
  onClose: () => void;
  onSave: (answer: string) => Promise<boolean | void> | boolean | void;
}

export default function ExplainPopover({ session, onClose, onSave }: Props) {
  const request = useMemo<AskRequest>(
    () => ({
      bookId: session.bookId,
      bookTitle: session.bookTitle,
      mode: session.mode,
      selection: session.selection,
    }),
    [session.bookId, session.bookTitle, session.mode, session.selection],
  );
  const sessionApi = useAskSession(request);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [drawStatus, setDrawStatus] = useState("");
  const [drawError, setDrawError] = useState("");
  const [diagram, setDiagram] = useState<DiagramScript | null>(null);
  const diagramNodeIdRef = useRef<string | null>(null);
  const drawAbortRef = useRef<AbortController | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      drawAbortRef.current?.abort();
    };
  }, []);
  const [host, setHost] = useState({ width: 640, height: 480 });
  useLayoutEffect(() => {
    const parent = rootRef.current?.parentElement;
    if (!parent) return;
    const measure = () => setHost({ width: parent.clientWidth, height: parent.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);
  const box = clampExplainPopover({
    anchorX: session.x,
    anchorY: session.y,
    preferAbove: session.flip,
    hostWidth: host.width,
    hostHeight: host.height,
  });
  const transcript = formatAskTranscript([
    ...sessionApi.messages,
    ...(sessionApi.sending && sessionApi.streamText
      ? [{ role: "assistant", text: sessionApi.streamText }]
      : []),
  ]);
  const canSave = !saved && !sessionApi.sending && !saving && transcript.includes("答：");
  const transcriptRef = useRef(transcript);
  useEffect(() => {
    if (transcriptRef.current === transcript) return;
    transcriptRef.current = transcript;
    setSaved(false);
  }, [transcript]);
  const mode: AskMode = session.mode;

  const expand = () => {
    retainAskTurn(request);
    emitBookdesk("bookdesk:ask-selection", {
      bookId: session.bookId,
      bookTitle: session.bookTitle,
      mode: session.mode,
      selection: session.selection,
    });
    onClose();
  };

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      const savedCard = await onSave(transcript);
      if (savedCard === false) return;
      setSaved(true);
    } finally {
      setSaving(false);
    }
  };

  const stopDraw = () => {
    drawAbortRef.current?.abort();
    drawAbortRef.current = null;
  };

  const drawDiagram = async () => {
    if (drawing || sessionApi.sending) return;
    const controller = new AbortController();
    drawAbortRef.current = controller;
    setDrawing(true);
    setDrawError("");
    setDrawStatus("正在构思图解…");
    try {
      const outcome = await generateDiagramWithCheck({
        prompt: "把这段阅读内容和解释画成一张清晰的动态图解，突出核心概念与关系。",
        bookId: session.bookId,
        bookTitle: session.bookTitle,
        selection: session.selection,
        explanation: transcript,
        allowFuture: sessionApi.allowFuture,
        signal: controller.signal,
        onStatus: setDrawStatus,
      });
      setDiagram(outcome.script);
      if (!diagramNodeIdRef.current) {
        diagramNodeIdRef.current = `diagram-${crypto.randomUUID()}`;
      }
      emitBookdesk("bookdesk:add-diagram-card", {
        nodeId: diagramNodeIdRef.current,
        script: outcome.script,
        title: outcome.script.title,
        bookId: session.bookId,
        quote: session.selection,
        source: session.source,
        location: session.location,
        allowFuture: sessionApi.allowFuture,
        repaired: outcome.repaired,
      });
    } catch (err) {
      if (!isDiagramCancelled(err)) {
        setDrawError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (drawAbortRef.current === controller) drawAbortRef.current = null;
      setDrawing(false);
      setDrawStatus("");
    }
  };

  return (
    <div
      ref={rootRef}
      className={`explain-popover nodrag nopan nowheel ${box.above ? "is-above" : ""}`}
      style={{ left: box.left, top: box.top, maxHeight: box.maxHeight }}
      role="dialog"
      aria-label={MODE_LABEL[mode]}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <header className="explain-head">
        <strong>{MODE_LABEL[mode]}</strong>
        <span className="explain-actions">
          <button type="button" onClick={expand} title="在侧栏里继续">
            <PanelRight size={13} />
            展开
          </button>
          <button type="button" className="explain-icon" onClick={onClose} title="关闭">
            <X size={14} />
          </button>
        </span>
      </header>
      <blockquote className="explain-quote">{session.selection}</blockquote>
      <p className="explain-scope">{askScopeHint(sessionApi.allowFuture)}</p>
      <label className="explain-future">
        <input
          type="checkbox"
          checked={sessionApi.allowFuture}
          disabled={sessionApi.sending}
          onChange={(event) => sessionApi.setAllowFuture(event.target.checked)}
        />
        <span>允许后续章节</span>
      </label>
      <div className="explain-messages" ref={sessionApi.listRef}>
        {sessionApi.messages.length === 0 && !sessionApi.sending ? (
          <p className="explain-empty">
            {mode === "ask" ? "就这段文字问点什么。" : "正在准备…"}
          </p>
        ) : (
          sessionApi.messages.map((message) => (
            <div key={message.id} className={`explain-message is-${message.role}`}>
              {message.text}
            </div>
          ))
        )}
        {sessionApi.sending && sessionApi.streamText ? (
          <div className="explain-message is-assistant is-streaming">{sessionApi.streamText}</div>
        ) : null}
        {sessionApi.sending && !sessionApi.streamText ? (
          <div className="explain-message is-pending">
            {sessionApi.toolStatus || "正在想…"}
          </div>
        ) : null}
        {diagram ? (
          <div className="explain-diagram-preview">
            <DiagramPlayer script={diagram} autoPlay compact />
          </div>
        ) : null}
        {drawing && drawStatus ? (
          <div className="explain-message is-pending">{drawStatus}</div>
        ) : null}
        {drawError ? (
          <div className="explain-message is-error">{drawError}</div>
        ) : null}
      </div>
      <div className="explain-tools">
        <button
          type="button"
          disabled={
            sessionApi.sending ||
            !sessionApi.messages.some((message) => message.role === "assistant")
          }
          onClick={() => void sessionApi.send(DETAIL_QUESTION, true)}
        >
          再详细讲讲
        </button>
        {drawing ? (
          <button
            type="button"
            onClick={stopDraw}
            title="停止生成图解"
          >
            <Square size={12} />
            停止画图
          </button>
        ) : (
          <button
            type="button"
            disabled={
              sessionApi.sending ||
              !sessionApi.messages.some((message) => message.role === "assistant")
            }
            onClick={() => void drawDiagram()}
            title="把这段解释画成动态图解，并放到书桌"
          >
            <PenTool size={13} />
            {diagram ? "重画图解" : "画成图解"}
          </button>
        )}
        <button type="button" disabled={!canSave} onClick={() => void save()}>
          <StickyNote size={13} />
          {saved ? "已放到书桌" : saving ? "保存中…" : "存为卡片"}
        </button>
      </div>
      <div className="explain-composer">
        <textarea
          ref={sessionApi.inputRef}
          value={sessionApi.input}
          rows={2}
          disabled={sessionApi.sending}
          placeholder={mode === "ask" ? "问点什么，Enter 发送" : "继续追问，Enter 发送"}
          onChange={(event) => sessionApi.setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void sessionApi.send();
            }
          }}
        />
        {sessionApi.sending ? (
          <button type="button" className="explain-send" onClick={sessionApi.stop} title="停止">
            <Square size={13} />
          </button>
        ) : (
          <button
            type="button"
            className="explain-send"
            disabled={!sessionApi.input.trim()}
            onClick={() => void sessionApi.send()}
            title="发送"
          >
            <Send size={14} />
          </button>
        )}
      </div>
    </div>
  );
}
