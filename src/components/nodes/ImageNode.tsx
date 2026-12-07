import { useEffect, useState, type ReactNode } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Image as ImageIcon, X } from "lucide-react";
import { Library } from "../../mygo";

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

export function ImageCard({ id, data: d, selected, children }: {
  id: string; data: ImageNodeData; selected?: boolean; children?: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [caption, setCaption] = useState(d.caption ?? "");
  useEffect(() => setFailed(false), [d.src]);
  useEffect(() => { if (editing) setCaption(d.caption ?? ""); }, [editing, d.caption]);
  const replaceImage = () => {
    void Library.pickImage()
      .then((relPath) => {
        if (!relPath) return;
        const name = relPath.split("/").pop() ?? "";
        if (!name) return;
        window.dispatchEvent(
          new CustomEvent("bookdesk:update-node", {
            detail: { nodeId: id, patch: { imageRelPath: relPath, src: `books://localhost/image/${name}` } },
          }),
        );
      })
      .catch(() => {});
  };
  const commit = () => {
    window.dispatchEvent(new CustomEvent("bookdesk:update-node", { detail: { nodeId: id, patch: { caption: caption.trim() } } }));
    setEditing(false);
  };
  return <figure className={`card image-card ${selected ? "is-selected" : ""}`}
    onDoubleClick={() => { if (!editing) setEditing(true); }}>
    {children}
    <button className="node-delete" title="删除图片" onClick={(event) => {
      event.stopPropagation();
      window.dispatchEvent(new CustomEvent("bookdesk:delete-node", { detail: { nodeId: id } }));
    }}><X size={13} /></button>
    {d.src && !failed ? <img src={d.src} alt={d.caption ?? ""} draggable={false} onError={() => setFailed(true)} /> :
      <div className="image-placeholder"><ImageIcon size={22} strokeWidth={1.5} />
        <span>{failed ? "图片暂时无法显示" : "图片卡片"}</span>
        <button className="text-button nodrag" onClick={(e) => { e.stopPropagation(); replaceImage(); }}>选择本机图片</button>
      </div>}
    {editing ? <div className="card-edit nodrag" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <input aria-label="图片说明" autoFocus value={caption} onChange={(e) => setCaption(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setEditing(false); }} />
      <div className="card-edit-actions">
        <button className="text-button" onClick={replaceImage}>替换图片</button>
        <button className="text-button" onClick={() => setEditing(false)}>取消</button>
        <button className="small-primary" onClick={commit}>保存</button>
      </div>
    </div> : d.caption ? <figcaption>{d.caption}</figcaption> : null}
  </figure>;
}
