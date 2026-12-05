import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { PanelRightClose } from "lucide-react";
import { getAssetUrlsByImport } from "@tldraw/assets/imports.vite";
import {
  Tldraw, createShapeId, react, type Editor, type TLEditorSnapshot, type TLShapeId,
} from "tldraw";
import "tldraw/tldraw.css";
import "./canvasLab.css";
import { Board, Library, Reading, type ImportedNote } from "../../mygo";
import {
  CANVAS_LAB_SAVE_DELAY, CANVAS_LAB_VERSION, CARD_DIMENSIONS,
  makeLabEnvelope, parseLabEnvelope, prepareLegacyCanvas,
  type LabCardType, type LabEnvelope, type LabReading, type LegacyCanvasSnapshot,
} from "../../lib/canvasLab";
import { createAutosave, flushOnLeave } from "../../lib/autosave";
import { isBoardDeleted } from "../../lib/boardLifecycle";
import { REVEAL_EVENT, type RevealTarget } from "../../lib/reveal";
import { BookCard, type BookNodeData } from "../nodes/BookNode";
import { LabCardContext, cardData, isLabCard, labShapeUtils, type LabCardShape } from "./shapes";
import { WorkspaceActions, workspaceComponents, workspaceThemes } from "./WorkspaceTools";
import { labConversationKey, workspaceLayout, WORKSPACE_MIN_PANEL, type WorkspaceChrome, type WorkspaceTab } from "../../lib/canvasWorkspace";
import type { LibraryBook } from "../LibraryDrawer";

export interface CanvasLabHandle { flush: () => Promise<boolean>; retry: () => Promise<boolean>; switchPage: (id: string) => void }
interface Props {
  board: { id: string; name: string };
  source: LegacyCanvasSnapshot;
  controllerRef?: Ref<CanvasLabHandle>;
  onExit: () => void;
  onOpenLibrary: () => void;
  onAddImage: () => void;
  onSaveError: (message: string) => void;
  fullscreenOpen?: boolean;
  onReady?: (editor: Editor) => void;
  onChromeChange?: (chrome: WorkspaceChrome) => void;
  panelTab?: WorkspaceTab;
  onPanelTabChange?: (tab: WorkspaceTab) => void;
  panelWidth?: number;
  maxPanelWidth?: number;
  onPanelWidthChange?: (width: number) => void;
  companionAvailable?: boolean;
  onGenerateImage?: () => void;
  books?: LibraryBook[];
}
interface Initial { envelope: LabEnvelope | null; legacy: ReturnType<typeof prepareLegacyCanvas> | null }
const assetUrls = getAssetUrlsByImport();
const embeds: [] = [];
const noBooks: LibraryBook[] = [];
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const text = (value: unknown) => typeof value === "string" ? value : "";

export default function CanvasLab(props: Props) {
  const [initial, setInitial] = useState<Initial | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const saved = await Board.loadLab(props.board.id);
        if (cancelled) return;
        if (saved && saved.version !== CANVAS_LAB_VERSION) throw new Error("此副本来自更新版本，当前版本不能打开。");
        setInitial(saved
          ? { envelope: parseLabEnvelope(saved.documentJson, props.board.id), legacy: null }
          : { envelope: null, legacy: prepareLegacyCanvas(props.source) });
      } catch (err) { if (!cancelled) setError(message(err)); }
    })();
    return () => { cancelled = true; };
  }, [props.board.id, props.source]);
  if (initial) return <LabEditor {...props} initial={initial} />;
  return <section className="canvas-lab lab-loading">
    <div className={error ? "lab-error" : ""} role={error ? "alert" : "status"}>
      <p>{error || "正在打开白板副本…"}</p>
      {error ? <small>原画布和已保存的副本均保留。</small> : null}
      <button data-lab-action="exit" onClick={props.onExit}>返回原画布</button>
    </div>
  </section>;
}

function importLegacy(editor: Editor, legacy: NonNullable<Initial["legacy"]>) {
  editor.createShapes(legacy.cards.map(({ id, type, x, y, ...props }) => ({
    id: id as TLShapeId, type, x, y, props,
  })));
  for (const connection of legacy.connections) {
    const from = editor.getShape(connection.fromId as TLShapeId) as LabCardShape;
    const to = editor.getShape(connection.toId as TLShapeId) as LabCardShape;
    const id = connection.id as TLShapeId;
    editor.createShape({
      id, type: "arrow", x: from.x + from.props.w, y: from.y + from.props.h / 2,
      props: { start: { x: 0, y: 0 }, end: { x: to.x - from.x - from.props.w, y: to.y + to.props.h / 2 - from.y - from.props.h / 2 } },
    });
    editor.createBindings([
      { type: "arrow", fromId: id, toId: from.id, props: { terminal: "start", normalizedAnchor: { x: 1, y: 0.5 }, isExact: false, isPrecise: true } },
      { type: "arrow", fromId: id, toId: to.id, props: { terminal: "end", normalizedAnchor: { x: 0, y: 0.5 }, isExact: false, isPrecise: true } },
    ]);
  }
  editor.setCamera(legacy.camera);
}

function LabEditor({ board, initial, controllerRef, onSaveError, onReady, fullscreenOpen,
  onChromeChange, panelTab, onPanelTabChange, panelWidth, maxPanelWidth, onPanelWidthChange,
  companionAvailable, onGenerateImage, books = noBooks, ...actions }: Props & { initial: Initial }) {
  const editorRef = useRef<Editor | null>(null);
  const ready = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reading = useRef<Record<string, LabReading>>({ ...initial.envelope?.reading });
  const currentReading = useRef(new Set<string>());
  const warnings = initial.envelope?.warnings ?? initial.legacy?.warnings ?? [];
  const [status, setStatus] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const statusRef = useRef(status);
  const [fatal, setFatal] = useState("");
  const [pages, setPages] = useState({ pages: [] as WorkspaceChrome["pages"], currentPageId: "" });
  const [localTab, setLocalTab] = useState<WorkspaceTab>(null);
  const tab = panelTab === undefined ? localTab : panelTab;
  const setTab = useCallback((next: WorkspaceTab) => { setLocalTab(next); onPanelTabChange?.(next); }, [onPanelTabChange]);
  const [localWidth, setLocalWidth] = useState<number | null>(null);
  const localLayout = workspaceLayout(1400, false, !!tab, localWidth);
  const width = panelWidth ?? localLayout.panelWidth;
  const maximumWidth = maxPanelWidth ?? localLayout.maxPanelWidth;
  const resizePanel = (next: number) => {
    const clamped = Math.min(maximumWidth, Math.max(WORKSPACE_MIN_PANEL, next));
    if (onPanelWidthChange) onPanelWidthChange(clamped); else setLocalWidth(clamped);
  };
  const [bookProgress, setBookProgress] = useState(reading.current);
  const [dock, setDock] = useState<{ id: string; data: BookNodeData } | null>(null);
  const dockRef = useRef(dock); dockRef.current = dock;
  const [inspector, setInspector] = useState<{ id: TLShapeId; type: LabCardType; data: Record<string, unknown> } | null>(null);
  const [editingId, setEditingId] = useState<TLShapeId | null>(null);
  const inspectorRef = useRef(inspector); inspectorRef.current = inspector;
  const opening = useRef(0);
  const updateStatus = useCallback((next: typeof status) => { statusRef.current = next; setStatus(next); }, []);
  const autosave = useMemo(() => createAutosave(
    async (json: string) => {
      if (isBoardDeleted(board.id)) return;
      updateStatus("saving");
      await Board.saveLab({ boardId: board.id, version: CANVAS_LAB_VERSION, documentJson: json, updatedAt: 0 });
      updateStatus(timer.current === null ? "saved" : "dirty");
    },
    () => { updateStatus("error"); onSaveError("白板副本未能保存，改动仍在窗口中。请点击重试。"); },
    CANVAS_LAB_SAVE_DELAY,
  ), [board.id, onSaveError, updateStatus]);
  const capture = useCallback(() => {
    const snapshot = editorRef.current!.getSnapshot();
    return JSON.stringify(makeLabEnvelope(board.id,
      snapshot.document as unknown as Record<string, unknown>,
      snapshot.session as unknown as Record<string, unknown>, reading.current, warnings));
  }, [board.id, warnings]);
  const stage = useCallback(() => {
    try { autosave.schedule(capture()); return true; }
    catch (error) { updateStatus("error"); onSaveError(message(error)); return false; }
  }, [autosave, capture, onSaveError, updateStatus]);
  const schedule = useCallback(() => {
    if (!ready.current) return;
    if (timer.current !== null) clearTimeout(timer.current);
    updateStatus("dirty");
    timer.current = setTimeout(() => {
      timer.current = null;
      if (stage()) void autosave.flush();
    }, CANVAS_LAB_SAVE_DELAY);
  }, [autosave, stage, updateStatus]);
  const flush = useCallback(async () => {
    if (!ready.current || isBoardDeleted(board.id)) return true;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (!stage()) return false;
    await autosave.flush();
    return statusRef.current !== "error";
  }, [autosave, board.id, stage]);
  useImperativeHandle(controllerRef, () => ({ flush, retry: flush, switchPage: (id) => {
    const editor = editorRef.current;
    if (editor?.getPages().some((page) => page.id === id)) { editor.complete(); editor.setCurrentPage(id as any); }
  } }), [flush]);
  useEffect(() => { onChromeChange?.({ status, ...pages }); }, [onChromeChange, pages, status]);

  const addCard = useCallback((type: LabCardType, data: Record<string, unknown>) => {
    const editor = editorRef.current;
    if (!editor || !ready.current) return null;
    const kind = type === "bookdesk-book" ? "book" : type === "bookdesk-note" ? "text" : type === "bookdesk-image" ? "image" : "character";
    const size = type === "bookdesk-book" ? { w: 240, h: 330 } : CARD_DIMENSIONS[kind], center = editor.getViewportPageBounds().center;
    const id = createShapeId();
    editor.markHistoryStoppingPoint();
    editor.createShape({ id, type, x: center.x - size.w / 2, y: center.y - size.h / 2,
      props: { ...size, legacyId: "", dataJson: JSON.stringify(data) } });
    editor.select(id);
    return id;
  }, []);
  const openBook = useCallback(async (data: Record<string, unknown>, reveal?: RevealTarget) => {
    const editor = editorRef.current;
    if (!editor) return;
    const bookId = text(data.bookId);
    if (!bookId) { onSaveError("这张书卡没有书籍引用。"); return; }
    editor.blur(); setTab("reading");
    const request = ++opening.current;
    if (dockRef.current?.data.bookId === bookId) {
      if (reveal) window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: reveal }));
      return;
    }
    let progress: LabReading | null = Object.hasOwn(reading.current, bookId) ? reading.current[bookId]! : null;
    try {
      const stored = await Reading.getProgress(bookId);
      progress = currentReading.current.has(bookId) ? reading.current[bookId]! : stored?.cfi ? stored : progress;
    } catch { /* 数据库暂不可读时沿用副本中的位置。 */ }
    if (!ready.current || request !== opening.current) return;
    setDock({ id: `lab-reader:${board.id}:${bookId}`, data: { ...data, bookId, ...(progress ?? {}), reveal: reveal ?? null } });
    window.dispatchEvent(new CustomEvent("bookdesk:active-book", { detail: { bookId } }));
  }, [board.id, onSaveError, setTab]);
  const openCard = useCallback((id: TLShapeId, reveal?: RevealTarget) => {
    const editor = editorRef.current, shape = editor?.getShape(id);
    if (!editor || !shape || !isLabCard(shape)) return;
    editor.select(id);
    if (shape.type === "bookdesk-book") void openBook(cardData(shape), reveal);
    else { setEditingId(id); editor.blur(); }
  }, [openBook]);
  const openProperties = useCallback((id: TLShapeId) => {
    const editor = editorRef.current, shape = editor?.getShape(id);
    if (!editor || !shape || !isLabCard(shape)) return;
    editor.select(id); editor.blur();
    setInspector({ id, type: shape.type, data: cardData(shape) }); setTab("card");
  }, [setTab]);
  const onMount = useCallback((editor: Editor) => {
    editorRef.current = editor;
    try {
      if (initial.envelope) editor.loadSnapshot({
        document: initial.envelope.document, session: initial.envelope.session ?? undefined,
      } as unknown as TLEditorSnapshot);
      else importLegacy(editor, initial.legacy!);
      editor.clearHistory();
      // 文件和网页只走本机选择器；保留 SDK 的文本粘贴和内部形状复制。
      const disabled = () => onSaveError("请使用「图片」按钮添加本机图片，网址可写入笔记。");
      editor.registerExternalAssetHandler("url", null);
      editor.registerExternalAssetHandler("file", null);
      editor.registerExternalContentHandler("url", disabled);
      editor.registerExternalContentHandler("files", disabled);
      editor.registerExternalContentHandler("file-replace", disabled);
      editor.registerExternalContentHandler("embed", disabled);
      editor.registerExternalContentHandler("svg-text", disabled);
      editor.registerExternalContentHandler("excalidraw", disabled);
      ready.current = true;
      const unlisten = editor.store.listen(schedule, { scope: "document" });
      const stopSession = react("bookdesk lab session", () => {
        editor.getCamera(); editor.getCurrentPageId();
        const selected = editor.getSelectedShapeIds();
        const pageState = { pages: editor.getPages().map(({ id, name }) => ({ id, name })), currentPageId: editor.getCurrentPageId() };
        setPages((current) => JSON.stringify(current) === JSON.stringify(pageState) ? current : pageState);
        const active = editor.getSelectedShapes().find((shape) => shape.type === "bookdesk-book");
        window.dispatchEvent(new CustomEvent("bookdesk:active-book", {
          detail: { bookId: active && isLabCard(active) ? text(cardData(active).bookId) : null },
        }));
        schedule();
      });
      const stopBooks = react("bookdesk lab books", () => {
        const cards = editor.getCurrentPageShapes().filter(isLabCard);
        window.dispatchEvent(new CustomEvent("bookdesk:board-books", {
          detail: { bookIds: cards.filter((s) => s.type === "bookdesk-book").map((s) => text(cardData(s).bookId)).filter(Boolean) },
        }));
        if (inspectorRef.current && !editor.getShape(inspectorRef.current.id)) setInspector(null);
      });
      const stopLeave = flushOnLeave(() => { void flush(); });
      onReady?.(editor);
      return () => {
        unlisten(); stopSession(); stopBooks();
        stopLeave(); ready.current = false; opening.current++;
        editorRef.current = null;
      };
    } catch (error) {
      ready.current = false;
      setFatal(message(error));
      return () => { editorRef.current = null; };
    }
    // 每个已校验的副本只初始化一次；更新 UI 不重建编辑器和阅读器。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { if (fullscreenOpen) editorRef.current?.blur(); }, [fullscreenOpen]);
  useEffect(() => {
    const pickImageForShape = (id: TLShapeId, type: "bookdesk-image" | "bookdesk-character") => {
      const owner = editorRef.current;
      void Library.pickImage().then((path) => {
        const editor = editorRef.current, shape = editor?.getShape(id);
        if (!ready.current || editor !== owner || !path || !shape || !isLabCard(shape) || shape.type !== type) return;
        const patch = type === "bookdesk-image"
          ? { src: `books://localhost/image/${path.split("/").pop()}`, imageRelPath: path }
          : { imageRelPath: path };
        editor!.markHistoryStoppingPoint();
        editor!.updateShape({ id, type, props: { dataJson: JSON.stringify({ ...cardData(shape), ...patch }) } });
      }).catch((error) => onSaveError(message(error)));
    };
    const handlers: Record<string, (detail: any) => void> = {
      "bookdesk:lab-open-shape": ({ id }) => { if (id) void openCard(id); },
      "bookdesk:lab-properties": ({ id }) => { if (id) openProperties(id); },
      "bookdesk:lab-replace-image": ({ id }) => pickImageForShape(id, "bookdesk-image"),
      "bookdesk:lab-replace-avatar": ({ id }) => pickImageForShape(id, "bookdesk-character"),
      "bookdesk:add-text-card": () => {
        const id = addCard("bookdesk-note", { title: "", body: "" });
        if (id) openCard(id);
      },
      "bookdesk:lab-blur": () => { editorRef.current?.blur(); },
      "bookdesk:add-image-card": ({ relPath, boardId }) => {
        if (boardId && boardId !== board.id) return;
        const name = text(relPath).split("/").pop();
        if (name) addCard("bookdesk-image", { src: `books://localhost/image/${name}`, imageRelPath: relPath, caption: "" });
      },
      "bookdesk:add-book": (detail) => {
        if (!detail.bookId) return;
        const existing = editorRef.current?.getCurrentPageShapes().filter(isLabCard)
          .find((shape) => shape.type === "bookdesk-book" && cardData(shape).bookId === detail.bookId);
        const id = existing?.id ?? addCard("bookdesk-book", { bookId: detail.bookId, title: detail.title, author: detail.author });
        if (id) {
          editorRef.current?.select(id).zoomToSelection();
          if (detail.reveal) void openCard(id, detail.reveal);
        }
      },
      [REVEAL_EVENT]: (detail: RevealTarget) => {
        if (dockRef.current?.data.bookId === detail.bookId) { setTab("reading"); return; }
        const shape = editorRef.current?.getCurrentPageShapes().filter(isLabCard)
          .find((s) => s.type === "bookdesk-book" && cardData(s).bookId === detail.bookId);
        if (shape) void openCard(shape.id, detail);
        else {
          const book = books.find((item) => item.id === detail.bookId);
          void openBook({ bookId: detail.bookId, title: book?.title ?? "这本书", author: book?.author }, detail);
        }
      },
      "bookdesk:add-quote-card": (d) => {
        if (!d.quote) return;
        addCard("bookdesk-note", { title: d.title ?? "", body: d.body ?? "", quote: d.quote,
          source: d.source ?? "", sourceBookId: d.bookId ?? null, quoteLocation: d.location ?? null });
        window.dispatchEvent(new CustomEvent("bookdesk:quote-card-added", { detail: { bookId: d.bookId ?? null } }));
      },
      "bookdesk:add-note-cards": (detail: { notes?: ImportedNote[]; skipped?: number }) => {
        const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
        const existing = new Set(editorRef.current?.getCurrentPageShapes().filter(isLabCard)
          .map((s) => { const d = cardData(s); return normalize(text(d.quote) || text(d.body)); }));
        let added = 0, skipped = detail.skipped ?? 0;
        for (const note of detail.notes ?? []) {
          const key = normalize(note.quote || note.note || "");
          if (!key || existing.has(key)) { skipped++; continue; }
          existing.add(key);
          const id = addCard("bookdesk-note", { title: "", body: note.note ?? "", quote: note.quote,
            source: [note.bookTitle, note.chapter].filter(Boolean).join(" · "), sourceBookId: note.bookId,
            quoteLocation: note.location });
          if (id) {
            const editor = editorRef.current!, shape = editor.getShape(id)!;
            editor.updateShape({ id, type: "bookdesk-note", x: shape.x + (added % 3) * 360, y: shape.y + Math.floor(added / 3) * 280 });
            added++;
          }
        }
        window.dispatchEvent(new CustomEvent("bookdesk:note-cards-added", { detail: { added, skipped } }));
      },
      "bookdesk:add-character": (d) => {
        const data = { bookId: d.bookId ?? "", name: text(d.name).trim().slice(0, 24) || "未命名人物", description: "" };
        const id = addCard("bookdesk-character", data);
        if (d.openChat && id) window.dispatchEvent(new CustomEvent("bookdesk:open-chat", { detail: { ...data, characterId: null,
          bookTitle: d.bookTitle, sessionKey: labConversationKey(board.id, id, data.bookId), isCopy: true } }));
      },
      "bookdesk:update-node": ({ nodeId, patch }) => {
        const editor = editorRef.current, shape = editor?.getShape(nodeId);
        if (!editor || !shape || !isLabCard(shape) || !patch) return;
        editor.markHistoryStoppingPoint();
        editor.updateShape({ id: shape.id, type: shape.type, props: { dataJson: JSON.stringify({ ...cardData(shape), ...patch }) } });
      },
      "bookdesk:delete-node": ({ nodeId }) => {
        const editor = editorRef.current;
        if (editor?.getShape(nodeId)) { editor.markHistoryStoppingPoint(); editor.deleteShape(nodeId); }
      },
      "bookdesk:book-progress": (d) => {
        if (!d.bookId || !d.cfi) return;
        reading.current[d.bookId] = { cfi: d.cfi, spineIndex: d.spineIndex ?? 0, percent: d.percent ?? 0, chapter: d.chapter ?? "" };
        currentReading.current.add(d.bookId); schedule();
        setBookProgress({ ...reading.current });
      },
      "bookdesk:fit-view": () => { editorRef.current?.zoomToFit(); },
      "bookdesk:retry-board-save": ({ id }) => { if (id === board.id) schedule(); },
      "bookdesk:find-in-book": ({ nodeId }) => {
        if (dockRef.current?.id !== nodeId) void openCard(nodeId);
      },
    };
    const stops = Object.entries(handlers).map(([name, handler]) => {
      const listener = (event: Event) => handler((event as CustomEvent).detail ?? {});
      window.addEventListener(name, listener);
      return () => window.removeEventListener(name, listener);
    });
    return () => stops.forEach((stop) => stop());
  }, [addCard, board.id, books, onSaveError, openBook, openCard, openProperties, schedule, setTab]);

  const run = (action: (editor: Editor) => void) => {
    const editor = editorRef.current;
    if (editor && ready.current) { editor.complete(); editor.markHistoryStoppingPoint(); action(editor); }
  };
  const commit = () => {
    if (!inspector) return;
    run((editor) => {
      const shape = editor.getShape(inspector.id);
      if (shape && isLabCard(shape)) editor.updateShape({
        id: shape.id, type: shape.type, props: { dataJson: JSON.stringify({ ...cardData(shape), ...inspector.data }) },
      });
    });
    setInspector(null); setTab(dockRef.current ? "reading" : null);
  };
  const toolActions = useMemo(() => ({
    addNote: () => { const id = addCard("bookdesk-note", { title: "", body: "" }); if (id) openCard(id); },
    addCharacter: () => { const id = addCard("bookdesk-character", { name: "未命名人物", description: "" }); if (id) openCard(id); },
    addImage: actions.onAddImage, openLibrary: actions.onOpenLibrary, generateImage: onGenerateImage ?? (() => {}),
  }), [actions.onAddImage, actions.onOpenLibrary, addCard, onGenerateImage, openCard]);
  const cardContext = useMemo(() => ({
    boardId: board.id, reading: bookProgress, books: Object.fromEntries(books.map((book) => [book.id, { ...book }])),
    editingId, onEditingChange: setEditingId,
  }), [board.id, bookProgress, books, editingId]);
  return <section className="canvas-lab" style={{ "--workspace-panel-width": `${width}px` } as React.CSSProperties}>
    {!onChromeChange ? <header className="lab-standalone-chrome">
      <strong>新版预览</strong><small>{board.name} · 独立副本</small>
      <span className={`lab-save-status ${status}`} role="status">{({ saved: "已保存", dirty: "未保存", saving: "保存中…", error: "保存失败" })[status]}</span>
      {status === "error" ? <button data-lab-action="retry" onClick={() => void flush()}>重试</button> : null}
      <button data-lab-action="exit" onClick={actions.onExit}>返回原画布</button>
    </header> : null}
    {warnings.length ? <details className="lab-warnings"><summary>{warnings.length} 条导入提示</summary>{warnings.map((w) => <p key={w}>{w}</p>)}</details> : null}
    <div className="lab-workspace">
      <div className="lab-editor">
        <WorkspaceActions.Provider value={toolActions}><LabCardContext.Provider value={cardContext}>
          <Tldraw shapeUtils={labShapeUtils} assetUrls={assetUrls} embeds={embeds} onMount={onMount} components={workspaceComponents} themes={workspaceThemes} />
        </LabCardContext.Provider></WorkspaceActions.Provider>
      </div>
      <aside className={`lab-side ${tab ? "is-open" : ""}`} aria-label="工作区侧面板" aria-hidden={!tab} inert={!tab}
        onPointerDownCapture={() => editorRef.current?.blur()}>
        <button className="lab-panel-resize" role="separator" aria-label="调整侧面板宽度" aria-orientation="vertical"
          aria-valuemin={WORKSPACE_MIN_PANEL} aria-valuemax={maximumWidth} aria-valuenow={width}
          onKeyDown={(event) => {
            const next = event.key === "ArrowLeft" ? width + 20 : event.key === "ArrowRight" ? width - 20
              : event.key === "Home" ? WORKSPACE_MIN_PANEL : event.key === "End" ? maximumWidth : null;
            if (next === null) return;
            event.preventDefault(); event.stopPropagation(); resizePanel(next);
          }}
          onPointerDown={(event) => {
            event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
            event.currentTarget.dataset.startX = String(event.clientX); event.currentTarget.dataset.startWidth = String(width);
          }}
          onPointerMove={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const next = Number(event.currentTarget.dataset.startWidth) + Number(event.currentTarget.dataset.startX) - event.clientX;
            resizePanel(next);
          }} />
        <div className="lab-side-content">
        <nav className="lab-panel-tabs" aria-label="工作区面板">
          <button data-workspace-tab="reading" aria-pressed={tab === "reading"} disabled={!dock} onClick={() => setTab("reading")}>阅读</button>
          <button data-workspace-tab="card" aria-pressed={tab === "card"} onClick={() => setTab("card")}>卡片</button>
          <button data-workspace-tab="companion" aria-pressed={tab === "companion"} disabled={!companionAvailable} onClick={() => setTab("companion")}>伴读</button>
          <button className="lab-close-reader" title="收起面板" onClick={() => { opening.current++; setTab(null); }}><PanelRightClose size={15} />收起</button>
        </nav>
        <div className={`lab-pane lab-reader ${tab === "reading" ? "is-active" : ""}`} aria-label="白板阅读区"
          aria-hidden={tab !== "reading"} inert={tab !== "reading"} onPointerDownCapture={() => editorRef.current?.blur()}
          onKeyDown={(event) => event.stopPropagation()}>
        {dock ? <>
        <BookCard key={dock.id} id={dock.id} data={dock.data} selected readingOwner="dock" />
        </> : <p className="lab-panel-empty">在书卡上点“阅读”即可打开书页。</p>}
        </div>
      <div className={`lab-pane lab-inspector ${tab === "card" ? "is-active" : ""}`} aria-label="编辑副本卡片"
        aria-hidden={tab !== "card"} inert={tab !== "card"}
        onPointerDownCapture={() => editorRef.current?.blur()} onKeyDown={(event) => event.stopPropagation()}>
        {inspector ? <>
        <strong>编辑副本</strong>
        {(["bookdesk-character", "bookdesk-image"].includes(inspector.type) ? [] : ["title"]).map((key) =>
          <label key={key}>标题<input value={text(inspector.data[key])} onChange={(e) => setInspector({ ...inspector, data: { ...inspector.data, [key]: e.target.value } })} /></label>)}
        {inspector.type === "bookdesk-character" ? <label>名字<input value={text(inspector.data.name)}
          onChange={(e) => setInspector({ ...inspector, data: { ...inspector.data, name: e.target.value } })} /></label> : null}
        <label>{inspector.type === "bookdesk-character" ? "描述" : inspector.type === "bookdesk-image" ? "说明" : "笔记"}
          <textarea value={text(inspector.data[inspector.type === "bookdesk-character" ? "description" : inspector.type === "bookdesk-image" ? "caption" : "body"])}
            onChange={(e) => setInspector({ ...inspector, data: { ...inspector.data, [inspector.type === "bookdesk-character" ? "description" : inspector.type === "bookdesk-image" ? "caption" : "body"]: e.target.value } })} /></label>
        {text(inspector.data.quote) ? <blockquote>{text(inspector.data.quote)}</blockquote> : null}
        {inspector.data.sourceBookId && inspector.data.quoteLocation ? <button onClick={() => {
          const location = inspector.data.quoteLocation as Record<string, unknown>;
          window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: { bookId: inspector.data.sourceBookId, ...location, query: "" } }));
        }}>回到书里</button> : null}
        {inspector.type === "bookdesk-character" && text(inspector.data.bookId) ? <button onClick={() => {
          window.dispatchEvent(new CustomEvent("bookdesk:open-chat", { detail: { ...inspector.data, characterId: null, isCopy: true,
            sessionKey: labConversationKey(board.id, inspector.id, text(inspector.data.bookId)) } }));
        }}>与副本人物对话</button> : null}
        {inspector.type === "bookdesk-character" ? <button onClick={() => {
          void Library.pickImage().then((path) => {
            if (path) setInspector((current) => current && current.id === inspector.id ? { ...current, data: { ...current.data, imageRelPath: path } } : current);
          }).catch((e) => onSaveError(message(e)));
        }}>选择头像</button> : null}
        <div className="lab-inspector-actions">
          <button data-lab-action="commit" onClick={commit}>保存修改</button>
          <button onClick={() => { setInspector(null); setTab(dockRef.current ? "reading" : null); }}>取消</button>
          <button onClick={() => { run((e) => e.deleteShape(inspector.id)); setInspector(null); }}>移除卡片</button>
        </div>
        </> : <p className="lab-panel-empty">选择卡片后点“属性”。文字可直接双击卡片编辑。</p>}
      </div>
      </div></aside>
    </div>
    {fatal ? <div className="lab-error" role="alert"><p>{fatal}</p><p>副本未被覆盖。</p><button onClick={actions.onExit}>返回原画布</button></div> : null}
  </section>;
}
