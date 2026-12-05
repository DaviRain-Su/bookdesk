import { createContext, useContext, useEffect, useRef, useState } from "react";
import { DEFAULT_THEME, DefaultStylePanel, useEditor, useValue, type TLComponents, type TLUiStylePanelProps } from "tldraw";
import { ArrowLeftRight, ArrowUpRight, BookOpen, ChevronDown, Frame, Hand, Image, Maximize2, Minus, MousePointer2, Pencil, Plus, Redo2, Square, StickyNote, Undo2, UserRound } from "lucide-react";
import { isLabCard } from "./shapes";

export const WorkspaceActions = createContext({
  addNote: () => {}, addCharacter: () => {}, addImage: () => {}, openLibrary: () => {}, generateImage: () => {},
});
// Canvas-drawn overlays read the SDK theme rather than CSS variables.
export const workspaceThemes = { default: {
  ...DEFAULT_THEME,
  colors: {
    light: { ...DEFAULT_THEME.colors.light, background: "#f5f4f0", selectionStroke: "#2f6b52", selectionFill: "#2f6b523d" },
    dark: { ...DEFAULT_THEME.colors.dark, background: "#f5f4f0", selectionStroke: "#2f6b52", selectionFill: "#2f6b523d" },
  },
} };

function Toolbar() {
  const editor = useEditor(), actions = useContext(WorkspaceActions);
  const tool = useValue("workspace tool", () => editor.getCurrentToolId(), [editor]);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);
  const choose = (id: string) => { editor.complete(); editor.setCurrentTool(id); editor.focus(); setOpen(false); };
  const add = (action: () => void) => { setOpen(false); editor.complete(); action(); };
  return <nav ref={ref} className="lab-tools" aria-label="画布工具" onPointerDown={(e) => e.stopPropagation()}
    onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); } }}>
    <button title="选择 / 拖动（V）" aria-pressed={tool === "select"} onClick={() => choose("select")}><MousePointer2 size={18} /><span>选择</span></button>
    <button className="lab-tool-movable" title="平移画布（H）" aria-pressed={tool === "hand"} onClick={() => choose("hand")}><Hand size={18} /><span>平移</span></button>
    <button className="lab-tool-movable" title="连线（A）" aria-pressed={tool === "arrow"} onClick={() => choose("arrow")}><ArrowUpRight size={18} /><span>连线</span></button>
    <span className="tool-sep" />
    <button title="新建笔记卡" onClick={() => add(actions.addNote)}><StickyNote size={18} /><span>笔记卡</span></button>
    <button className="lab-tool-image" title="添加本机图片" onClick={() => add(actions.addImage)}><Image size={18} /><span>图片</span></button>
    <button className="lab-add" aria-expanded={open} onClick={() => setOpen(!open)}><Plus size={17} /><span>添加</span><ChevronDown size={12} /></button>
    {open ? <div className="lab-add-menu" role="menu">
      <button role="menuitem" onClick={() => add(actions.openLibrary)}><BookOpen size={16} />书籍</button>
      <button role="menuitem" onClick={() => add(actions.addNote)}><StickyNote size={16} />笔记卡</button>
      <button role="menuitem" onClick={() => add(actions.addImage)}><Image size={16} />本机图片</button>
      <button role="menuitem" onClick={() => add(actions.addCharacter)}><UserRound size={16} />人物</button>
      <button role="menuitem" onClick={() => add(actions.generateImage)}><Image size={16} />AI 生成图片</button>
      <hr />
      <button role="menuitem" onClick={() => choose("hand")}><Hand size={16} />平移画布</button>
      <button role="menuitem" onClick={() => choose("arrow")}><ArrowUpRight size={16} />连线</button>
      <button role="menuitem" onClick={() => choose("draw")}><Pencil size={16} />画笔</button>
      <button role="menuitem" onClick={() => choose("geo")}><Square size={16} />形状</button>
      <button role="menuitem" onClick={() => choose("frame")}><Frame size={16} />框架</button>
      <button role="menuitem" onClick={() => choose("text")}>T　绘图文本</button>
    </div> : null}
  </nav>;
}

function Navigation() {
  const editor = useEditor();
  const zoom = useValue("workspace zoom", () => Math.round(editor.getZoomLevel() * 100), [editor]);
  const selected = useValue("workspace selection", () => editor.getSelectedShapes(), [editor]);
  const canUndo = useValue("workspace undo", () => editor.getCanUndo(), [editor]);
  const canRedo = useValue("workspace redo", () => editor.getCanRedo(), [editor]);
  const active = selected[0];
  const run = (action: () => void) => { editor.complete(); editor.markHistoryStoppingPoint(); action(); editor.focus(); };
  return <>
    <div className="lab-navigation" aria-label="画布视图" onPointerDown={(e) => e.stopPropagation()}>
      <button title="缩小" onClick={() => editor.zoomOut()}><Minus size={14} /></button><span>{zoom}%</span>
      <button title="放大" onClick={() => editor.zoomIn()}><Plus size={14} /></button>
      <button title="适应窗口" onClick={() => editor.zoomToFit()}><Maximize2 size={14} /></button>
    </div>
    <div className="lab-selection-tools" aria-label="画布操作" onPointerDown={(e) => e.stopPropagation()}>
      <button data-lab-action="undo" title="撤销（⌘Z）" disabled={!canUndo} onClick={() => editor.undo()}><Undo2 size={15} /></button>
      <button data-lab-action="redo" title="重做（⌘⇧Z）" disabled={!canRedo} onClick={() => editor.redo()}><Redo2 size={15} /></button>
      {selected.length > 1 ? <>
        <button data-lab-action="group" onClick={() => run(() => editor.groupShapes(editor.getSelectedShapeIds()))}>组合</button>
        <button title="左对齐" onClick={() => run(() => editor.alignShapes(editor.getSelectedShapeIds(), "left"))}><ArrowLeftRight size={15} />对齐</button>
        <button disabled={selected.length < 3} onClick={() => run(() => editor.distributeShapes(editor.getSelectedShapeIds(), "horizontal"))}>分布</button>
      </> : null}
      {selected.some((shape) => shape.type === "group") ? <button onClick={() => run(() => editor.ungroupShapes(editor.getSelectedShapeIds()))}>取消组合</button> : null}
      {selected.length === 1 && active && isLabCard(active) ? <button onClick={() =>
        window.dispatchEvent(new CustomEvent("bookdesk:lab-properties", { detail: { id: active.id } }))}>属性</button> : null}
      {selected.length ? <button onClick={() => run(() => editor.deleteShapes(editor.getSelectedShapeIds()))}>移除</button> : null}
    </div>
  </>;
}

function StylePanel(props: TLUiStylePanelProps) {
  const editor = useEditor();
  const custom = useValue("workspace custom selection", () => editor.getSelectedShapes().some(isLabCard), [editor]);
  return custom ? null : <DefaultStylePanel {...props} />;
}

export const workspaceComponents: TLComponents = {
  Toolbar, NavigationPanel: Navigation, StylePanel, MenuPanel: null, QuickActions: null, HelperButtons: null,
};
