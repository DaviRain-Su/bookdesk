import { lazy, memo, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import {
  Copy,
  ImageDown,
  LayoutGrid,
  MapPin,
  Maximize2,
  PencilLine,
  Send,
  Square,
  Undo2,
  X,
} from "lucide-react";
import { ActiveBookContext } from "../ActiveBookContext";
import { emitBookdesk } from "../../lib/events";
import { deleteNode, updateNode } from "./nodeActions";
import ErrorBoundary from "../ErrorBoundary";
import type { DiagramBookRef } from "../../lib/diagram/generate";
import type { DiagramScript } from "../../lib/diagram/types";
import type { BookLocation } from "../../types";

const DiagramPlayer = lazy(() => import("../diagram/DiagramPlayer"));

export interface DiagramNodeData {
  title?: string;
  script?: DiagramScript;
  previousScript?: DiagramScript;
  previousTitle?: string;
  prompt?: string;
  quote?: string;
  source?: string;
  sourceBookId?: string | null;
  /** 多书联动生成的图解卡保留全部参与书籍，微调时复用同一组多书上下文。 */
  sourceBooks?: DiagramBookRef[];
  /** 生成该图解卡时引用的画布原卡 id，拆成卡片网时继续保持回连溯源。 */
  sourceCardIds?: string[];
  quoteLocation?: BookLocation | null;
  allowFuture?: boolean;
  repaired?: boolean;
  [key: string]: unknown;
}

function notifyToast(message: string, kind: "info" | "error" = "info") {
  emitBookdesk("bookdesk:toast", { message, kind });
}

const DiagramNode = memo(function DiagramNode({ id, data, selected }: NodeProps) {
  return (
    <ErrorBoundary variant="card" title="图解显示异常" resetKey={id}>
      <DiagramCard id={id} data={data as DiagramNodeData} selected={selected}>
        <Handle type="target" position={Position.Left} className="node-handle" />
        <Handle type="source" position={Position.Right} className="node-handle" />
      </DiagramCard>
    </ErrorBoundary>
  );
});

export default DiagramNode;

export function DiagramCard({
  id,
  data: d,
  selected,
  children,
}: {
  id: string;
  data: DiagramNodeData;
  selected?: boolean;
  children?: ReactNode;
}) {
  const activeBookId = useContext(ActiveBookContext);
  const otherBook =
    !!activeBookId && !!d.sourceBookId && d.sourceBookId !== activeBookId;
  const [refineOpen, setRefineOpen] = useState(false);
  const [refineInput, setRefineInput] = useState("");
  const [refining, setRefining] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const script = d.script;
  const heading = (d.title || script?.title || "手绘图解").trim();

  const stopRefine = () => {
    abortRef.current?.abort();
    abortRef.current = null;
  };

  const submitRefine = async () => {
    const instruction = refineInput.trim();
    if (!instruction || refining || !script) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setRefining(true);
    setError("");
    setStatus("正在按要求微调…");
    let isCancelled: ((err: unknown) => boolean) | null = null;
    try {
      const { generateDiagramWithCheck, isDiagramCancelled } = await import(
        "../../lib/diagram/generate"
      );
      isCancelled = isDiagramCancelled;
      const outcome = await generateDiagramWithCheck({
        prompt: instruction,
        bookId: d.sourceBookId ?? "",
        bookTitle: d.source?.split(" · ")[0]?.trim() || "",
        books: d.sourceBooks,
        selection: d.quote ?? "",
        allowFuture: Boolean(d.allowFuture),
        existingScript: script,
        signal: controller.signal,
        onStatus: setStatus,
      });
      updateNode(id, {
        previousScript: script,
        previousTitle: heading,
        title: outcome.script.title || heading,
        script: outcome.script,
        prompt: instruction,
        repaired: outcome.repaired,
      });
      setRefineInput("");
      setRefineOpen(false);
    } catch (err) {
      if (!isCancelled?.(err)) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setRefining(false);
      setStatus("");
    }
  };

  const revertPrevious = () => {
    if (!d.previousScript) return;
    updateNode(id, {
      script: d.previousScript,
      title: d.previousTitle || d.previousScript.title || "手绘图解",
      previousScript: undefined,
      previousTitle: undefined,
    });
    notifyToast("已退回上一版图解");
  };

  const openLightbox = () => {
    if (!script) return;
    emitBookdesk("bookdesk:preview-diagram", { title: heading, source: d.source, script });
  };

  const handleCopyPNG = async () => {
    if (!script) return;
    try {
      const { copyDiagramPNG } = await import("../../lib/diagram/exportPng");
      await copyDiagramPNG(script);
      notifyToast("已复制图解图片");
    } catch (err) {
      notifyToast(err instanceof Error ? err.message : "复制图片失败", "error");
    }
  };

  const handleSavePNG = async () => {
    if (!script) return;
    try {
      const { exportDiagramPNG } = await import("../../lib/diagram/exportPng");
      const res = await exportDiagramPNG(script, heading);
      if (res.saved) notifyToast("已保存图解图片");
    } catch (err) {
      notifyToast(err instanceof Error ? err.message : "保存图片失败", "error");
    }
  };

  return (
    <article
      className={`card diagram-card ${otherBook ? "is-other-book" : ""} ${selected ? "is-selected" : ""}`}
    >
      {children}
      <button
        className="node-delete"
        title="删除图解"
        onClick={(event) => {
          event.stopPropagation();
          stopRefine();
          deleteNode(id);
        }}
      >
        <X size={13} />
      </button>

      <header className="diagram-card-head">
        <span className="diagram-card-title">{heading}</span>
        <span className="diagram-card-head-right nodrag">
          {d.source ? (
            <span className="diagram-card-source">
              <span>{d.source}</span>
              {d.quoteLocation && d.sourceBookId ? (
                <button
                  type="button"
                  className="quote-locate"
                  title="回到书里"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!d.sourceBookId || !d.quoteLocation) return;
                    emitBookdesk("bookdesk:open-quote-location", {
                      bookId: d.sourceBookId,
                      quote: d.quote ?? "",
                      location: d.quoteLocation,
                    });
                  }}
                >
                  <MapPin size={11} />
                </button>
              ) : null}
            </span>
          ) : null}
          {script ? (
            <span className="diagram-head-icons" onPointerDown={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="diagram-icon-btn"
                title="复制高清图片"
                aria-label="复制高清图片"
                onClick={() => void handleCopyPNG()}
              >
                <Copy size={12} />
              </button>
              <button
                type="button"
                className="diagram-icon-btn"
                title="保存 PNG 图片"
                aria-label="保存 PNG 图片"
                onClick={() => void handleSavePNG()}
              >
                <ImageDown size={12} />
              </button>
              <button
                type="button"
                className="diagram-icon-btn"
                title="放大播放"
                aria-label="放大播放"
                onClick={openLightbox}
              >
                <Maximize2 size={12} />
              </button>
            </span>
          ) : null}
        </span>
      </header>

      {script ? (
        <Suspense fallback={<div className="diagram-empty">正在加载图解…</div>}>
          <DiagramPlayer
            script={script}
            extraActions={
              <>
                {d.previousScript ? (
                  <button
                    type="button"
                    className="diagram-refine-toggle"
                    onClick={revertPrevious}
                    title="退回到微调前的上一版图解"
                  >
                    <Undo2 size={12} />
                    撤回
                  </button>
                ) : null}
                <button
                  type="button"
                  className="diagram-refine-toggle"
                  onClick={() => {
                    emitBookdesk("bookdesk:layout-diagram-on-board", {
                      script,
                      anchorNodeId: id,
                      bookId: d.sourceBookId ?? null,
                      source: d.source || heading,
                      quoteLocation: d.quoteLocation ?? null,
                      sourceCardIds: d.sourceCardIds,
                    });
                  }}
                  title="把图解里的节点和连线拆成书桌上可自由编辑的真实卡片"
                >
                  <LayoutGrid size={12} />
                  拆成卡片
                </button>
                <button
                  type="button"
                  className={`diagram-refine-toggle ${refineOpen ? "is-active" : ""}`}
                  onClick={() => {
                    setError("");
                    setRefineOpen((v) => !v);
                  }}
                  title="通过一句话微调这张图解"
                >
                  <PencilLine size={12} />
                  微调
                </button>
              </>
            }
          />
        </Suspense>
      ) : (
        <div className="diagram-empty">图解内容缺失</div>
      )}

      {refineOpen ? (
        <div
          className="diagram-refine nodrag nopan nowheel"
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <div className="diagram-refine-row">
            <input
              type="text"
              value={refineInput}
              disabled={refining}
              autoFocus
              placeholder="怎么改？例如：把左边两个框拉开点，用红色标出核心冲突"
              onChange={(e) => setRefineInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submitRefine();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  if (refining) stopRefine();
                  else setRefineOpen(false);
                }
              }}
            />
            {refining ? (
              <button
                type="button"
                className="diagram-refine-send is-stop"
                onClick={stopRefine}
                title="停止微调"
                aria-label="停止微调"
              >
                <Square size={12} />
              </button>
            ) : (
              <button
                type="button"
                className="diagram-refine-send"
                disabled={!refineInput.trim()}
                onClick={() => void submitRefine()}
                title="应用微调"
              >
                <Send size={13} />
              </button>
            )}
          </div>
          {status ? <p className="diagram-refine-status">{status}</p> : null}
          {error ? <p className="diagram-refine-error">{error}</p> : null}
        </div>
      ) : null}
    </article>
  );
}
