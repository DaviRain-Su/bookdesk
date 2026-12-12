import { memo, useEffect, useRef, useState } from "react";
import { NodeResizer, type NodeProps } from "@xyflow/react";
import { Pencil, X } from "lucide-react";
import { asSectionTone, SECTION_TONES, type SectionToneId } from "../../lib/sectionFrame";
import { deleteNode, updateNode } from "./nodeActions";

export interface SectionNodeData {
  title?: string;
  tone?: SectionToneId;
  [key: string]: unknown;
}

const SectionNode = memo(function SectionNode({ id, data, selected }: NodeProps) {
  const d = data as SectionNodeData;
  const tone = asSectionTone(d.tone);
  const titleText = typeof d.title === "string" && d.title.trim() ? d.title : "主题分组";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(titleText);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  const startEdit = () => {
    setDraft(titleText);
    setEditing(true);
  };

  const commit = () => {
    setEditing(false);
    const trimmed = draft.trim() || "主题分组";
    if (trimmed !== d.title) {
      updateNode(id, { title: trimmed });
    }
  };

  return (
    <div className={`section-frame tone-${tone} ${selected ? "is-selected" : ""}`}>
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={240}
        minHeight={160}
        lineClassName="section-resize-line"
        handleClassName="section-resize-handle"
      />
      <header className="section-frame-head">
        {editing ? (
          <input
            ref={inputRef}
            className="section-title-input nodrag"
            value={draft}
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commit();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setEditing(false);
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="section-title-btn"
            title="双击或点击改名"
            onDoubleClick={(event) => {
              event.stopPropagation();
              startEdit();
            }}
          >
            <span>{titleText}</span>
          </button>
        )}

        <div className="section-frame-tools nodrag">
          <div className="section-tone-dots" role="group" aria-label="分组底色">
            {SECTION_TONES.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`section-tone-dot ${tone === item.id ? "is-active" : ""}`}
                style={{ backgroundColor: item.swatch }}
                title={item.label}
                aria-label={`底色：${item.label}`}
                onClick={(event) => {
                  event.stopPropagation();
                  updateNode(id, { tone: item.id });
                }}
              />
            ))}
          </div>
          <button
            type="button"
            className="section-tool-btn"
            title="重命名分组"
            aria-label="重命名分组"
            onClick={(event) => {
              event.stopPropagation();
              startEdit();
            }}
          >
            <Pencil size={12} />
          </button>
          <button
            type="button"
            className="section-tool-btn is-danger"
            title="删除分组框（保留内部卡片）"
            aria-label="删除分组框"
            onClick={(event) => {
              event.stopPropagation();
              deleteNode(id);
            }}
          >
            <X size={13} />
          </button>
        </div>
      </header>
    </div>
  );
});

export default SectionNode;
