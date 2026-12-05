import { useEffect, useState, type ReactNode } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Image as ImageIcon, X } from "lucide-react";

export interface ImageNodeData {
  cardId?: string;
  src?: string;
  caption?: string;
  imageRelPath?: string;
  [key: string]: unknown;
}

export default function ImageNode({ id, data, selected }: NodeProps) {
  return <ImageCard id={id} data={data as ImageNodeData} selected={selected}>
    <Handle type="target" position={Position.Left} className="node-handle" />
    <Handle type="source" position={Position.Right} className="node-handle" />
  </ImageCard>;
}

export function ImageCard({ id, data: d, selected, children, editing = false, onEditingChange, onReplace }: {
  id: string; data: ImageNodeData; selected?: boolean; children?: ReactNode;
  editing?: boolean; onEditingChange?: (value: boolean) => void; onReplace?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const [caption, setCaption] = useState(d.caption ?? "");
  useEffect(() => setFailed(false), [d.src]);
  useEffect(() => { if (editing) setCaption(d.caption ?? ""); }, [editing, d.caption]);
  const commit = () => {
    window.dispatchEvent(new CustomEvent("bookdesk:update-node", { detail: { nodeId: id, patch: { caption: caption.trim() } } }));
    onEditingChange?.(false);
  };
  return <figure className={`card image-card ${selected ? "is-selected" : ""}`}
    onDoubleClick={() => onEditingChange?.(true)}>
    {children}
    <button className="node-delete" title="删除图片" onClick={(event) => {
      event.stopPropagation();
      window.dispatchEvent(new CustomEvent("bookdesk:delete-node", { detail: { nodeId: id } }));
    }}><X size={13} /></button>
    {d.src && !failed ? <img src={d.src} alt={d.caption ?? ""} draggable={false} onError={() => setFailed(true)} /> :
      <div className="image-placeholder"><ImageIcon size={22} strokeWidth={1.5} />
        <span>{failed ? "图片暂时无法显示" : "图片卡片"}</span>
        {onReplace ? <button className="text-button" onClick={onReplace}>选择本机图片</button> : null}
      </div>}
    {editing ? <div className="card-edit" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <input aria-label="图片说明" autoFocus value={caption} onChange={(e) => setCaption(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") onEditingChange?.(false); }} />
      <div className="card-edit-actions">
        {onReplace ? <button className="text-button" onClick={onReplace}>替换图片</button> : null}
        <button className="text-button" onClick={() => onEditingChange?.(false)}>取消</button>
        <button className="small-primary" onClick={commit}>保存</button>
      </div>
    </div> : d.caption ? <figcaption>{d.caption}</figcaption> : null}
  </figure>;
}
