import { createContext, useContext, useState } from "react";
import { BaseBoxShapeUtil, HTMLContainer, T, useValue, type TLShape, type TLShapeId } from "tldraw";
import { BookOpen, SlidersHorizontal } from "lucide-react";
import type { LabCardType } from "../../lib/canvasLab";
import { labConversationKey } from "../../lib/canvasWorkspace";
import { TextCard, type TextNodeData } from "../nodes/TextNode";
import { ImageCard, type ImageNodeData } from "../nodes/ImageNode";
import { CharacterCard, type CharacterNodeData } from "../nodes/CharacterNode";

export interface LabShapeProps { w: number; h: number; dataJson: string; legacyId: string }
declare module "@tldraw/tlschema" {
  interface TLGlobalShapePropsMap {
    "bookdesk-book": LabShapeProps; "bookdesk-note": LabShapeProps;
    "bookdesk-image": LabShapeProps; "bookdesk-character": LabShapeProps;
  }
}
export type LabCardShape = TLShape<LabCardType>;
export const isLabCard = (shape: TLShape): shape is LabCardShape => shape.type.startsWith("bookdesk-");
export function cardData(shape: LabCardShape): Record<string, unknown> {
  const data: unknown = JSON.parse(shape.props.dataJson);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("卡片数据已损坏。");
  return data as Record<string, unknown>;
}
export const openLabShape = (id: TLShapeId) => window.dispatchEvent(new CustomEvent("bookdesk:lab-open-shape", { detail: { id } }));
const text = (value: unknown) => typeof value === "string" ? value : "";
export const LabCardContext = createContext<{
  boardId: string; reading: Record<string, { percent: number }>; books: Record<string, Record<string, unknown>>;
  editingId: TLShapeId | null; onEditingChange: (id: TLShapeId | null) => void;
}>({
  boardId: "", reading: {}, books: {}, editingId: null, onEditingChange: () => {},
});
const dataValidator = T.string.refine((value) => {
  const data: unknown = JSON.parse(value);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid card data");
  return value;
});

function BookCover({ data: d }: { data: Record<string, unknown> }) {
  const [failed, setFailed] = useState(false);
  return <div className="lab-book-cover">
    {!failed && d.coverRelPath ? <img src={`books://localhost/cover/${text(d.bookId)}`} alt={text(d.title)} draggable={false}
      onError={() => setFailed(true)} /> : <div className="lab-book-placeholder"><BookOpen size={38} strokeWidth={1} />
        <h2>{text(d.title) || "未命名书籍"}</h2><p>{text(d.author) || "未知作者"}</p></div>}
  </div>;
}

abstract class CardUtil extends BaseBoxShapeUtil<LabCardShape> {
  static override props = { w: T.positiveNumber, h: T.positiveNumber, dataJson: dataValidator, legacyId: T.string };
  override getDefaultProps(): LabShapeProps { return { w: 320, h: 260, dataJson: "{}", legacyId: "" }; }
  override canEdit() { return false; }
  override getIndicatorPath(shape: LabCardShape) { const path = new Path2D(); path.rect(0, 0, shape.props.w, shape.props.h); return path; }
  override onDoubleClick(shape: LabCardShape) { openLabShape(shape.id); }
  override component(shape: LabCardShape) {
    const editor = this.editor, d = cardData(shape);
    const selected = useValue("card selected", () => editor.getSelectedShapeIds().includes(shape.id), [editor, shape.id]);
    const { boardId, reading, books, editingId, onEditingChange } = useContext(LabCardContext);
    const editing = editingId === shape.id;
    const setEditing = (active: boolean) => {
      editor.select(shape.id);
      onEditingChange(active ? shape.id : null);
      if (active) editor.blur(); else editor.focus();
    };
    return <HTMLContainer style={{ width: shape.props.w, height: shape.props.h }}>
      <div className={`lab-card ${shape.type}`} data-lab-legacy-id={shape.props.legacyId} data-lab-shape-id={shape.id}>
        <div className="lab-card-controls" onPointerDown={(e) => e.stopPropagation()}>
          <button data-lab-open title={shape.type === "bookdesk-book" ? "阅读" : "编辑"} onClick={() => openLabShape(shape.id)}>
            {shape.type === "bookdesk-book" ? "阅读" : "编辑"}</button>
          <button title="卡片属性" onClick={() => window.dispatchEvent(new CustomEvent("bookdesk:lab-properties", { detail: { id: shape.id } }))}><SlidersHorizontal size={12} /></button>
        </div>
        {shape.type === "bookdesk-book" ? <article className={`card lab-book-card ${selected ? "is-selected" : ""}`}
          onDoubleClick={() => openLabShape(shape.id)}>
          <BookCover data={{ ...books[text(d.bookId)], ...d }} /><strong>{text(d.title) || "未命名书籍"}</strong><span>{text(d.author) || "未知作者"}</span>
          <small>{Math.round(((reading?.[text(d.bookId)]?.percent ?? Number(d.percent)) || 0) * 100)}% · 双击阅读</small>
        </article> : shape.type === "bookdesk-note" ?
          <TextCard id={shape.id} data={d as TextNodeData} selected={selected} editing={editing} onEditingChange={setEditing} /> :
          shape.type === "bookdesk-image" ?
            <ImageCard id={shape.id} data={d as ImageNodeData} selected={selected} editing={editing} onEditingChange={setEditing}
              onReplace={() => window.dispatchEvent(new CustomEvent("bookdesk:lab-replace-image", { detail: { id: shape.id } }))} /> :
            <CharacterCard id={shape.id} data={d as CharacterNodeData} selected={selected} editing={editing} onEditingChange={setEditing}
              onPickAvatar={() => window.dispatchEvent(new CustomEvent("bookdesk:lab-replace-avatar", { detail: { id: shape.id } }))}
              sessionKey={labConversationKey(boardId, shape.id, text(d.bookId))} />}
      </div>
    </HTMLContainer>;
  }
}
class BookShapeUtil extends CardUtil { static override type = "bookdesk-book" as const; }
class NoteShapeUtil extends CardUtil { static override type = "bookdesk-note" as const; }
class ImageShapeUtil extends CardUtil { static override type = "bookdesk-image" as const; }
class CharacterShapeUtil extends CardUtil { static override type = "bookdesk-character" as const; }
export const labShapeUtils = [BookShapeUtil, NoteShapeUtil, ImageShapeUtil, CharacterShapeUtil];
