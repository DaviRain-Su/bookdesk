import { useContext, useState, type ReactNode } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { LayoutGrid, Loader2, MapPin, PencilLine, Send, X } from "lucide-react";
import { ActiveBookContext } from "../ActiveBookContext";
import DiagramPlayer from "../diagram/DiagramPlayer";
import { generateDiagramWithCheck, type DiagramScript } from "../../lib/diagram";
import type { BookLocation } from "../../types";

export interface DiagramNodeData {
  title?: string;
  script?: DiagramScript;
  prompt?: string;
  quote?: string;
  source?: string;
  sourceBookId?: string | null;
  quoteLocation?: BookLocation | null;
  allowFuture?: boolean;
  repaired?: boolean;
  [key: string]: unknown;
}

function updateNode(nodeId: string, patch: Record<string, unknown>) {
  window.dispatchEvent(
    new CustomEvent("bookdesk:update-node", { detail: { nodeId, patch } }),
  );
}

function deleteNode(nodeId: string) {
  window.dispatchEvent(new CustomEvent("bookdesk:delete-node", { detail: { nodeId } }));
}

export default function DiagramNode({ id, data, selected }: NodeProps) {
  return (
    <DiagramCard id={id} data={data as DiagramNodeData} selected={selected}>
      <Handle type="target" position={Position.Left} className="node-handle" />
      <Handle type="source" position={Position.Right} className="node-handle" />
    </DiagramCard>
  );
}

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

  const script = d.script;
  const heading = (d.title || script?.title || "手绘图解").trim();

  const submitRefine = async () => {
    const instruction = refineInput.trim();
    if (!instruction || refining || !script) return;
    setRefining(true);
    setError("");
    setStatus("正在按要求微调…");
    try {
      const outcome = await generateDiagramWithCheck({
        prompt: instruction,
        bookId: d.sourceBookId ?? "",
        bookTitle: d.source?.split(" · ")[0]?.trim() || "",
        selection: d.quote ?? "",
        allowFuture: Boolean(d.allowFuture),
        existingScript: script,
        onStatus: setStatus,
      });
      updateNode(id, {
        title: outcome.script.title || heading,
        script: outcome.script,
        prompt: instruction,
        repaired: outcome.repaired,
      });
      setRefineInput("");
      setRefineOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefining(false);
      setStatus("");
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
          deleteNode(id);
        }}
      >
        <X size={13} />
      </button>

      <header className="diagram-card-head">
        <span className="diagram-card-title">{heading}</span>
        {d.source ? (
          <span className="diagram-card-source">
            <span>{d.source}</span>
            {d.quoteLocation && d.sourceBookId ? (
              <button
                type="button"
                className="quote-locate nodrag"
                title="回到书里"
                onClick={(event) => {
                  event.stopPropagation();
                  window.dispatchEvent(
                    new CustomEvent("bookdesk:open-quote-location", {
                      detail: {
                        bookId: d.sourceBookId,
                        quote: d.quote ?? "",
                        location: d.quoteLocation,
                      },
                    }),
                  );
                }}
              >
                <MapPin size={11} />
              </button>
            ) : null}
          </span>
        ) : null}
      </header>

      {script ? (
        <DiagramPlayer
          script={script}
          extraActions={
            <>
              <button
                type="button"
                className="diagram-refine-toggle"
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent("bookdesk:layout-diagram-on-board", {
                      detail: {
                        script,
                        anchorNodeId: id,
                        bookId: d.sourceBookId ?? null,
                        source: d.source || heading,
                      },
                    }),
                  );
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
                  setRefineOpen(false);
                }
              }}
            />
            <button
              type="button"
              className="diagram-refine-send"
              disabled={refining || !refineInput.trim()}
              onClick={() => void submitRefine()}
              title="应用微调"
            >
              {refining ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
            </button>
          </div>
          {status ? <p className="diagram-refine-status">{status}</p> : null}
          {error ? <p className="diagram-refine-error">{error}</p> : null}
        </div>
      ) : null}
    </article>
  );
}
