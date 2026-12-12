import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  addEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
  type Connection,
  type Edge,
  type Node,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { BookPlus, Library, Map as MapIcon, Maximize2, Minus, Plus, Redo2, Undo2 } from "lucide-react";
import BookNode from "./nodes/BookNode";
import TextNode from "./nodes/TextNode";
import ImageNode from "./nodes/ImageNode";
import CharacterNode from "./nodes/CharacterNode";
import DiagramNode from "./nodes/DiagramNode";
import SectionNode from "./nodes/SectionNode";
import { ActiveBookContext, BookCardSettingsContext } from "./ActiveBookContext";
import type { Tool } from "./Toolbar";
import { Board, Characters, Notes, type ImportedNote, type ReadingSettings } from "../mygo";
import type { BookLocation } from "../types";
import type { DiagramBookRef } from "../lib/diagram/generate";
import type { DiagramScript } from "../lib/diagram/types";
import { parseEdges, parseNodes, serializeEdges, serializeNodes, type BoardMeta } from "../lib/board";
import { createBoardHistory, type BoardSnapshot } from "../lib/boardHistory";
import {
  computeWrapSectionBounds,
  DEFAULT_SECTION_HEIGHT,
  DEFAULT_SECTION_WIDTH,
  findContainedNodeIds,
} from "../lib/sectionFrame";
import { asAiCardMode, findExcerptNode, planAiCardLink } from "../lib/aiCard";
import { emitBookdesk, onBookdesk } from "../lib/events";
import { imageSrc } from "../lib/library";
import type { RevealTarget } from "../lib/reveal";
import { createAutosave, flushOnLeave } from "../lib/autosave";
import { isBoardDeleted } from "../lib/boardLifecycle";
export { markBoardDeleted, restoreBoardSaving } from "../lib/boardLifecycle";

const nodeTypes = {
  book: BookNode,
  text: TextNode,
  image: ImageNode,
  character: CharacterNode,
  diagram: DiagramNode,
  section: SectionNode,
};

const FIT_VIEW_OPTIONS = { padding: 0.25 } as const;
const PAN_ON_DRAG_BUTTONS = [1, 2];
const PRO_OPTIONS = { hideAttribution: true } as const;
const DEFAULT_EDGE_OPTIONS = { type: "default" } as const;
const DELETE_KEY_CODE = ["Backspace", "Delete"];

const MINIMAP_PREF_KEY = "bookdesk.canvas.minimap";

function loadMiniMapPref(): boolean {
  try {
    return window.localStorage.getItem(MINIMAP_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

function miniMapNodeColor(node: Node, darkMode: boolean): string {
  switch (node.type) {
    case "section":
      return darkMode ? "rgba(82, 164, 125, 0.2)" : "rgba(47, 107, 82, 0.14)";
    case "book":
      return darkMode ? "#52a47d" : "#2f6b52";
    case "diagram":
      return darkMode ? "#5e85ad" : "#4b6f94";
    case "character":
      return darkMode ? "#b88a54" : "#a87a42";
    default:
      return darkMode ? "#4c5047" : "#c7c1b4";
  }
}

const ZoomBar = memo(function ZoomBar({
  canUndo,
  canRedo,
  showMiniMap,
  onUndo,
  onRedo,
  onToggleMiniMap,
}: {
  canUndo: boolean;
  canRedo: boolean;
  showMiniMap: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onToggleMiniMap: () => void;
}) {
  const { zoom } = useViewport();
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  return (
    <div className="zoom-bar">
      <button
        className="zoom-button"
        onClick={onUndo}
        disabled={!canUndo}
        title="撤销（⌘Z）"
        aria-label="撤销"
      >
        <Undo2 size={14} />
      </button>
      <button
        className="zoom-button"
        onClick={onRedo}
        disabled={!canRedo}
        title="重做（⌘⇧Z）"
        aria-label="重做"
      >
        <Redo2 size={14} />
      </button>
      <div className="zoom-sep" />
      <button className="zoom-button" onClick={() => zoomOut({ duration: 160 })} title="缩小">
        <Minus size={15} />
      </button>
      <span className="zoom-value">{Math.round(zoom * 100)}%</span>
      <button className="zoom-button" onClick={() => zoomIn({ duration: 160 })} title="放大">
        <Plus size={15} />
      </button>
      <div className="zoom-sep" />
      <button
        className="zoom-button"
        onClick={() => fitView({ duration: 260, padding: 0.2 })}
        title="适应窗口"
      >
        <Maximize2 size={14} />
      </button>
      <button
        className={`zoom-button ${showMiniMap ? "is-active" : ""}`}
        onClick={onToggleMiniMap}
        title={showMiniMap ? "隐藏小地图" : "显示小地图"}
        aria-label={showMiniMap ? "隐藏小地图" : "显示小地图"}
        aria-pressed={showMiniMap}
      >
        <MapIcon size={14} />
      </button>
    </div>
  );
});

interface Props {
  tool: Tool;
  board: BoardMeta;
  initialNodes: Node[];
  initialEdges: Edge[];
  initialViewport: Viewport;
  hasStoredViewport: boolean;
  hasBooks: boolean;
  darkMode?: boolean;
  readerSettings?: ReadingSettings;
  onAddBook: () => void;
  onOpenLibrary: () => void;
  onSaveError: (message: string) => void;
}

function nodeSize(node: Node): { width: number; height: number } {
  const style = node.style as { width?: number; height?: number } | undefined;
  if (node.type === "section") {
    return {
      width: Number(node.measured?.width ?? node.width ?? style?.width ?? DEFAULT_SECTION_WIDTH),
      height: Number(node.measured?.height ?? node.height ?? style?.height ?? DEFAULT_SECTION_HEIGHT),
    };
  }
  const width = Number(
    style?.width ??
      (node.type === "book" ? 640 : node.type === "diagram" ? 540 : 320),
  );
  const height =
    node.type === "book"
      ? 640
      : node.type === "diagram"
        ? 370
        : node.type === "text"
          ? 240
          : node.type === "character"
            ? 210
            : 260;
  return { width, height };
}

/** 新卡片避开已有卡片，向下寻找空位（忽略背景分组框）。 */
function findFreePosition(
  nodes: Node[],
  base: { x: number; y: number },
  size: { width: number; height: number },
): { x: number; y: number } {
  let position = { ...base };
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const collides = nodes.some((node) => {
      if (node.type === "section") return false;
      const s = nodeSize(node);
      return (
        node.position.x < position.x + size.width &&
        position.x < node.position.x + s.width &&
        node.position.y < position.y + size.height &&
        position.y < node.position.y + s.height
      );
    });
    if (!collides) break;
    position = { x: position.x, y: position.y + 40 };
  }
  return position;
}

function BoardCanvas({
  tool,
  board,
  initialNodes,
  initialEdges,
  initialViewport,
  hasStoredViewport,
  hasBooks,
  darkMode,
  readerSettings,
  onAddBook,
  onOpenLibrary,
  onSaveError,
}: Props) {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialEdges);
  const { screenToFlowPosition, setCenter, fitView, deleteElements } = useReactFlow();

  useEffect(() => {
    return onBookdesk("bookdesk:fit-view", () => {
      void fitView({ duration: 260, padding: 0.2 });
    });
  }, [fitView]);

  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;
  const viewportRef = useRef<Viewport>(initialViewport);
  const hydrated = useRef(false);
  const lastSerializedRef = useRef({
    nodes: serializeNodes(initialNodes),
    edges: serializeEdges(initialEdges),
  });
  const historyRef = useRef(
    createBoardHistory({
      nodesJson: lastSerializedRef.current.nodes,
      edgesJson: lastSerializedRef.current.edges,
    }),
  );
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const restoringHistoryRef = useRef(false);
  const historyTimerRef = useRef(0);
  const lastBookIds = useRef("");
  const [recentGraphBatch, setRecentGraphBatch] = useState<{
    nodeIds: string[];
    edgeIds: string[];
    count: number;
  } | null>(null);
  const graphBatchTimers = useRef<number[]>([]);
  useEffect(() => {
    return () => {
      for (const timer of graphBatchTimers.current) window.clearTimeout(timer);
      if (historyTimerRef.current) window.clearTimeout(historyTimerRef.current);
    };
  }, []);

  const autosave = useMemo(
    () => createAutosave(
      async (value: Parameters<typeof Board.save>[0]) => {
        if (isBoardDeleted(value.id)) return;
        await Board.save(value);
      },
      () => {
        onSaveError("画布未能保存，改动暂留在当前窗口；请稍后重试。");
      },
      500,
    ),
    [onSaveError],
  );

  const scheduleSave = useCallback(
    (nodesJson?: string, edgesJson?: string) => {
      if (isBoardDeleted(board.id)) return;
      autosave.schedule({
        id: board.id,
        name: board.name,
        viewportJson: JSON.stringify(viewportRef.current),
        nodesJson: nodesJson ?? serializeNodes(nodesRef.current),
        edgesJson: edgesJson ?? serializeEdges(edgesRef.current),
        updatedAt: Math.floor(Date.now() / 1000),
      });
    },
    [autosave, board.id, board.name],
  );

  const flush = useCallback(() => {
    scheduleSave();
    void autosave.flush();
  }, [autosave, scheduleSave]);

  const syncHistoryState = useCallback(() => {
    setHistoryState({
      canUndo: historyRef.current.canUndo(),
      canRedo: historyRef.current.canRedo(),
    });
  }, []);

  const commitPendingHistory = useCallback(() => {
    if (historyTimerRef.current) {
      window.clearTimeout(historyTimerRef.current);
      historyTimerRef.current = 0;
    }
    const recorded = historyRef.current.record({
      nodesJson: lastSerializedRef.current.nodes,
      edgesJson: lastSerializedRef.current.edges,
    });
    if (recorded) syncHistoryState();
  }, [syncHistoryState]);

  const applyHistorySnapshot = useCallback(
    (snapshot: BoardSnapshot) => {
      if (historyTimerRef.current) {
        window.clearTimeout(historyTimerRef.current);
        historyTimerRef.current = 0;
      }
      restoringHistoryRef.current = true;
      lastSerializedRef.current = { nodes: snapshot.nodesJson, edges: snapshot.edgesJson };
      setNodes(parseNodes(snapshot.nodesJson));
      setEdges(parseEdges(snapshot.edgesJson));
      syncHistoryState();
      if (!isBoardDeleted(board.id)) {
        autosave.schedule({
          id: board.id,
          name: board.name,
          viewportJson: JSON.stringify(viewportRef.current),
          nodesJson: snapshot.nodesJson,
          edgesJson: snapshot.edgesJson,
          updatedAt: Math.floor(Date.now() / 1000),
        });
      }
    },
    [autosave, board.id, board.name, setEdges, setNodes, syncHistoryState],
  );

  const undoBoard = useCallback(() => {
    commitPendingHistory();
    const prev = historyRef.current.undo();
    if (prev) applyHistorySnapshot(prev);
  }, [applyHistorySnapshot, commitPendingHistory]);

  const redoBoard = useCallback(() => {
    const next = historyRef.current.redo();
    if (next) applyHistorySnapshot(next);
  }, [applyHistorySnapshot]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (document.querySelector(".reader-overlay")) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT" ||
          active.isContentEditable)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        if (!historyRef.current.canUndo() && !historyTimerRef.current) return;
        event.preventDefault();
        undoBoard();
      } else if ((key === "z" && event.shiftKey) || (!event.metaKey && key === "y")) {
        if (!historyRef.current.canRedo()) return;
        event.preventDefault();
        redoBoard();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [redoBoard, undoBoard]);

  useEffect(() => {
    if (!hydrated.current) {
      hydrated.current = true;
      return;
    }
    if (restoringHistoryRef.current) {
      restoringHistoryRef.current = false;
      return;
    }
    const dragging = nodes.some((n) => n.dragging);
    if (dragging) {
      if (historyTimerRef.current) {
        window.clearTimeout(historyTimerRef.current);
        historyTimerRef.current = 0;
      }
      return;
    }
    const nextNodes = serializeNodes(nodes);
    const nextEdges = serializeEdges(edges);
    if (
      nextNodes === lastSerializedRef.current.nodes &&
      nextEdges === lastSerializedRef.current.edges
    ) {
      return;
    }
    lastSerializedRef.current = { nodes: nextNodes, edges: nextEdges };
    scheduleSave(nextNodes, nextEdges);

    if (historyTimerRef.current) {
      window.clearTimeout(historyTimerRef.current);
      historyTimerRef.current = 0;
    }
    historyTimerRef.current = window.setTimeout(() => {
      historyTimerRef.current = 0;
      if (historyRef.current.record({ nodesJson: nextNodes, edgesJson: nextEdges })) {
        syncHistoryState();
      }
    }, 350);
  }, [nodes, edges, scheduleSave, syncHistoryState]);

  useEffect(() => {
    const offRetry = onBookdesk("bookdesk:retry-board-save", (detail) => {
      if (detail?.id === board.id) flush();
    });
    const stop = flushOnLeave(flush);
    return () => {
      offRetry();
      stop();
    };
  }, [board.id, flush]);

  useEffect(() => {
    const ids = nodes
      .filter((n) => n.type === "book")
      .map((n) => (n.data as { bookId?: string }).bookId)
      .filter((v): v is string => typeof v === "string");
    const key = ids.join("|");
    if (key === lastBookIds.current) return;
    lastBookIds.current = key;
    emitBookdesk("bookdesk:board-books", { bookIds: ids });
  }, [nodes]);

  const persistNode = useCallback(
    (node: Node) => {
      if (node.type === "character") {
        const data = node.data as Record<string, unknown>;
        const characterId = typeof data.characterId === "string" ? data.characterId : null;
        const name = typeof data.name === "string" ? data.name.trim() : "";
        if (!characterId || !name) return;
        void Characters.save({
          id: characterId,
          bookId: String(data.bookId ?? ""),
          name,
          description: typeof data.description === "string" ? data.description : null,
          imageRelPath: typeof data.imageRelPath === "string" ? data.imageRelPath : null,
        }).catch(() => onSaveError("人物卡未能保存，请稍后重新编辑保存。"));
        return;
      }
      if (node.type !== "text" && node.type !== "image") return;
      const data = node.data as Record<string, unknown>;
      const quoteLocation = (data.quoteLocation as BookLocation | null | undefined) ?? null;
      void Notes.saveCard({
        id: typeof data.cardId === "string" ? data.cardId : null,
        type: node.type === "image" ? "image" : "text",
        title: typeof data.title === "string" ? data.title : null,
        body: typeof data.body === "string" ? data.body : null,
        quote: typeof data.quote === "string" ? data.quote : null,
        quoteLocation,
        imageRelPath: typeof data.imageRelPath === "string" ? data.imageRelPath : null,
        sourceBookId: typeof data.sourceBookId === "string" ? data.sourceBookId : null,
        characterName: null,
        origin: data.kind === "ai" ? "ai" : null,
      })
        .then((card) => {
          if (typeof data.cardId === "string") return;
          setNodes((nds) =>
            nds.map((n) => (n.id === node.id ? { ...n, data: { ...n.data, cardId: card.id } } : n)),
          );
        })
        .catch(() => onSaveError("笔记卡未能保存，请稍后重新编辑保存。"));
    },
    [onSaveError, setNodes],
  );

  const onConnect = useCallback(
    (connection: Connection) =>
      setEdges((eds) =>
        addEdge(
          {
            ...connection,
            id: `e-${crypto.randomUUID()}`,
            style: { stroke: "#b8b3a6", strokeWidth: 1.5 },
          },
          eds,
        ),
      ),
    [setEdges],
  );

  const addTextCard = useCallback(() => {
    const center = screenToFlowPosition({
      x: window.innerWidth / 2,
      y: window.innerHeight / 2,
    });
    const node: Node = {
      id: `text-${crypto.randomUUID()}`,
      type: "text",
      position: findFreePosition(
        nodesRef.current,
        { x: center.x - 150, y: center.y - 90 },
        { width: 300, height: 240 },
      ),
      data: { title: "", body: "" },
      style: { width: 300 },
    };
    setNodes((nds) => [...nds, node]);
    persistNode(node);
  }, [persistNode, screenToFlowPosition, setNodes]);

  const addSection = useCallback(() => {
    const selected = nodesRef.current.filter((n) => n.selected && n.type !== "section");
    const wrapped = computeWrapSectionBounds(selected, nodeSize);
    const center = screenToFlowPosition({
      x: window.innerWidth / 2,
      y: window.innerHeight / 2,
    });
    const rect = wrapped ?? {
      x: Math.round(center.x - DEFAULT_SECTION_WIDTH / 2),
      y: Math.round(center.y - DEFAULT_SECTION_HEIGHT / 2),
      width: DEFAULT_SECTION_WIDTH,
      height: DEFAULT_SECTION_HEIGHT,
    };
    const sectionCount = nodesRef.current.filter((n) => n.type === "section").length;
    const node: Node = {
      id: `section-${crypto.randomUUID()}`,
      type: "section",
      position: { x: rect.x, y: rect.y },
      data: { title: `主题分组 ${sectionCount + 1}`, tone: "sand" },
      style: { width: rect.width, height: rect.height },
      zIndex: -1,
      selected: true,
    };
    setNodes((nds) => [
      ...nds.map((n) => (n.selected ? { ...n, selected: false } : n)),
      node,
    ]);
  }, [screenToFlowPosition, setNodes]);

  useEffect(() => {
    return onBookdesk("bookdesk:add-text-card", () => addTextCard());
  }, [addTextCard]);

  useEffect(() => {
    return onBookdesk("bookdesk:add-section", () => addSection());
  }, [addSection]);

  useEffect(() => {
    return onBookdesk("bookdesk:add-book", (detail) => {
      if (!detail?.bookId) return;
      const existing = nodesRef.current.find(
        (n) => n.type === "book" && (n.data as { bookId?: string }).bookId === detail.bookId,
      );
      if (existing) {
        setNodes((nds) => nds.map((n) => ({ ...n, selected: n.id === existing.id })));
        void setCenter(existing.position.x + 320, existing.position.y + 300, {
          zoom: 1,
          duration: 420,
        });
        if (detail.reveal) {
          emitBookdesk("bookdesk:reveal-location", detail.reveal);
        }
        return;
      }
      const center = screenToFlowPosition({
        x: window.innerWidth / 2,
        y: window.innerHeight / 2,
      });
      const bookNodes = nodesRef.current.filter((n) => n.type === "book");
      let base = { x: center.x - 320, y: center.y - 300 };
      if (bookNodes.length > 0) {
        const rightEdge = Math.max(
          ...nodesRef.current.map((n) => n.position.x + nodeSize(n).width),
        );
        base = {
          x: rightEdge + 80,
          y: Math.min(...bookNodes.map((n) => n.position.y)),
        };
      }
      const position = findFreePosition(nodesRef.current, base, { width: 640, height: 640 });
      const node: Node = {
        id: `book-${crypto.randomUUID()}`,
        type: "book",
        position,
        data: {
          bookId: detail.bookId,
          title: detail.title ?? "未命名书籍",
          author: detail.author ?? null,
          ...(detail.reveal ? { reveal: detail.reveal } : {}),
        },
        style: { width: 640 },
      };
      setNodes((nds) => [...nds.map((n) => ({ ...n, selected: false })), { ...node, selected: true }]);
      void setCenter(position.x + 320, position.y + 300, { zoom: 1, duration: 420 });
    });
  }, [screenToFlowPosition, setCenter, setNodes]);

  useEffect(() => {
    return onBookdesk("bookdesk:reveal-location", (detail) => {
      if (!detail?.bookId) return;
      const node = nodesRef.current.find(
        (n) => n.type === "book" && (n.data as { bookId?: string }).bookId === detail.bookId,
      );
      if (!node) return;
      setNodes((nds) => nds.map((n) => ({ ...n, selected: n.id === node.id })));
      void setCenter(node.position.x + 320, node.position.y + 300, {
        zoom: 1,
        duration: 420,
      });
    });
  }, [setCenter, setNodes]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "f") return;
      if (document.querySelector(".reader-overlay")) return;
      event.preventDefault();
      const books = nodesRef.current.filter((n) => n.type === "book");
      const target = books.find((n) => n.selected) ?? books[0];
      if (!target) return;
      emitBookdesk("bookdesk:find-in-book", { nodeId: target.id });
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    return onBookdesk("bookdesk:add-quote-card", (detail) => {
      if (!detail?.quote) return;
      const bookNode = nodesRef.current.find(
        (n) => n.type === "book" && (n.data as { bookId?: string }).bookId === detail.bookId,
      );
      let base: { x: number; y: number };
      if (bookNode) {
        base = { x: bookNode.position.x + 700, y: bookNode.position.y + 60 };
      } else {
        const center = screenToFlowPosition({
          x: window.innerWidth / 2,
          y: window.innerHeight / 2,
        });
        base = { x: center.x - 160, y: center.y - 120 };
      }
      const position = findFreePosition(nodesRef.current, base, { width: 320, height: 240 });
      const node: Node = {
        id: `text-${crypto.randomUUID()}`,
        type: "text",
        position,
        data: {
          title: detail.title ?? "",
          body: detail.body ?? "",
          quote: detail.quote,
          source: detail.source ?? "",
          sourceBookId: detail.bookId ?? null,
          quoteLocation: detail.location ?? null,
        },
        style: { width: 320 },
      };
      setNodes((nds) => [...nds, node]);
      persistNode(node);
      // 全屏阅读里看不到画布，加完卡片回一句，免得以为没生效。
      emitBookdesk("bookdesk:quote-card-added", { bookId: detail.bookId ?? null });
    });
  }, [persistNode, screenToFlowPosition, setNodes]);

  useEffect(() => {
    return onBookdesk("bookdesk:add-ai-card", (detail) => {
      const quote = detail?.quote?.trim() ?? "";
      const answer = detail?.answer?.trim() ?? "";
      if (!quote || !answer) return;
      const bookId = detail?.bookId ?? "";
      const mode = asAiCardMode(detail?.mode);
      const location = detail?.location ?? null;
      const plan = planAiCardLink({
        nodes: nodesRef.current.map((node) => ({
          id: node.id,
          type: node.type,
          data: node.data as {
            quote?: string;
            sourceBookId?: string | null;
            quoteLocation?: { bookId?: string; cfi?: string | null } | null;
            kind?: string;
          },
        })),
        bookId,
        quote,
        cfi: location?.cfi ?? null,
        mode,
        excerptId: `text-${crypto.randomUUID()}`,
        aiId: `text-${crypto.randomUUID()}`,
      });
      const bookNode = nodesRef.current.find(
        (node) => node.type === "book" && (node.data as { bookId?: string }).bookId === bookId,
      );
      let base: { x: number; y: number };
      if (!plan.createExcerpt) {
        const excerpt = nodesRef.current.find((node) => node.id === plan.excerptId);
        base = excerpt
          ? { x: excerpt.position.x + 360, y: excerpt.position.y }
          : { x: (bookNode?.position.x ?? 0) + 700, y: (bookNode?.position.y ?? 0) + 60 };
      } else if (bookNode) {
        base = { x: bookNode.position.x + 700, y: bookNode.position.y + 60 };
      } else {
        const center = screenToFlowPosition({
          x: window.innerWidth / 2,
          y: window.innerHeight / 2,
        });
        base = { x: center.x - 160, y: center.y - 120 };
      }
      const created: Node[] = [];
      if (plan.createExcerpt) {
        const position = findFreePosition(nodesRef.current, base, { width: 320, height: 240 });
        created.push({
          id: plan.excerptId,
          type: "text",
          position,
          data: {
            title: "",
            body: "",
            quote,
            source: detail?.source ?? "",
            sourceBookId: bookId || null,
            quoteLocation: location,
            kind: "excerpt",
          },
          style: { width: 320 },
        });
        base = { x: position.x + 360, y: position.y };
      }
      const aiPosition = findFreePosition([...nodesRef.current, ...created], base, {
        width: 320,
        height: 240,
      });
      const aiNode: Node = {
        id: plan.aiId,
        type: "text",
        position: aiPosition,
        data: {
          title: plan.title,
          body: answer,
          quote,
          source: detail?.source ?? "",
          sourceBookId: bookId || null,
          quoteLocation: location,
          kind: "ai",
        },
        style: { width: 320 },
      };
      created.push(aiNode);
      setNodes((nds) => [...nds, ...created]);
      setEdges((eds) =>
        addEdge(
          {
            id: `e-${crypto.randomUUID()}`,
            source: plan.excerptId,
            target: plan.aiId,
            style: { stroke: "#b8b3a6", strokeWidth: 1.5 },
          },
          eds,
        ),
      );
      for (const node of created) persistNode(node);
      emitBookdesk("bookdesk:quote-card-added", { bookId: bookId || null });
    });
  }, [persistNode, screenToFlowPosition, setEdges, setNodes]);

  // 导入笔记：一次落一整批卡片，按三列排开，和画布上已有的同一段划线去重。
  useEffect(() => {
    return onBookdesk("bookdesk:add-note-cards", (detail) => {
      const notes = detail?.notes ?? [];
      if (notes.length === 0) return;
      const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
      const existing = new Set(
        nodesRef.current
          .filter((node) => node.type === "text")
          .map((node) => {
            const data = node.data as { quote?: string; body?: string };
            return normalize(data.quote ?? data.body ?? "");
          })
          .filter(Boolean),
      );
      let skipped = detail?.skipped ?? 0;
      const fresh: ImportedNote[] = [];
      for (const note of notes) {
        const key = normalize(note.quote || note.note || "");
        if (!key || existing.has(key)) {
          skipped++;
          continue;
        }
        existing.add(key);
        fresh.push(note);
      }
      if (fresh.length === 0) {
        emitBookdesk("bookdesk:note-cards-added", { added: 0, skipped });
        return;
      }
      const center = screenToFlowPosition({
        x: window.innerWidth / 2,
        y: window.innerHeight / 2,
      });
      const base = { x: center.x - 480, y: center.y - 260 };
      const all = [...nodesRef.current];
      const created: Node[] = fresh.map((note, index) => {
        const column = index % 3;
        const row = Math.floor(index / 3);
        const desired = { x: base.x + column * 360, y: base.y + row * 280 };
        const position = findFreePosition(all, desired, { width: 320, height: 240 });
        const source = [note.bookTitle, note.chapter].filter(Boolean).join(" · ");
        const node: Node = {
          id: `text-${crypto.randomUUID()}`,
          type: "text",
          position,
          data: {
            title: "",
            body: note.note ?? "",
            quote: note.quote,
            source,
            sourceBookId: note.bookId ?? null,
            quoteLocation: note.location ?? null,
          },
          style: { width: 320 },
        };
        all.push(node);
        return node;
      });
      setNodes((nds) => [...nds, ...created]);
      created.forEach((node) => persistNode(node));
      emitBookdesk("bookdesk:note-cards-added", { added: created.length, skipped });
    });
  }, [persistNode, screenToFlowPosition, setNodes]);

  useEffect(() => {
    return onBookdesk("bookdesk:add-character", (detail) => {
      if (!detail?.bookId) return;
      const bookId = detail.bookId;
      const name = (detail.name ?? "").trim().slice(0, 24) || "未命名人物";
      void Characters.save({
        id: null,
        bookId,
        name,
        description: null,
        imageRelPath: null,
      })
        .then((character) => {
          const bookNode = nodesRef.current.find(
            (n) => n.type === "book" && (n.data as { bookId?: string }).bookId === bookId,
          );
          let base: { x: number; y: number };
          if (bookNode) {
            base = { x: bookNode.position.x + 700, y: bookNode.position.y + 60 };
          } else {
            const center = screenToFlowPosition({
              x: window.innerWidth / 2,
              y: window.innerHeight / 2,
            });
            base = { x: center.x - 130, y: center.y - 100 };
          }
          const position = findFreePosition(nodesRef.current, base, { width: 260, height: 210 });
          const node: Node = {
            id: `character-${crypto.randomUUID()}`,
            type: "character",
            position,
            data: {
              characterId: character.id,
              bookId,
              name: character.name,
              description: "",
              imageRelPath: null,
            },
            style: { width: 260 },
          };
          setNodes((nds) => [...nds, node]);
          if (bookNode) {
            setEdges((eds) =>
              addEdge(
                {
                  id: `e-${crypto.randomUUID()}`,
                  source: bookNode.id,
                  target: node.id,
                  style: { stroke: "#b8b3a6", strokeWidth: 1.5 },
                },
                eds,
              ),
            );
          }
          if (detail.openChat) {
            // 全屏阅读里点「人物」：人物卡已经放到画布上，直接把对话面板打开。
            emitBookdesk("bookdesk:open-chat", {
              characterId: character.id,
              bookId,
              bookTitle: detail.bookTitle || "这本书",
              name: character.name,
              description: character.description ?? "",
            });
          }
        })
        .catch(() => {});
    });
  }, [screenToFlowPosition, setEdges, setNodes]);

  useEffect(() => {
    return onBookdesk("bookdesk:add-image-card", (detail) => {
      if (!detail?.relPath) return;
      if (detail.boardId && detail.boardId !== board.id) return;
      const name = detail.relPath.split("/").pop() ?? "";
      if (!name) return;
      const center = screenToFlowPosition({
        x: window.innerWidth / 2,
        y: window.innerHeight / 2,
      });
      const node: Node = {
        id: `image-${crypto.randomUUID()}`,
        type: "image",
        position: findFreePosition(
          nodesRef.current,
          { x: center.x - 160, y: center.y - 120 },
          { width: 320, height: 260 },
        ),
        data: {
          src: imageSrc(name),
          imageRelPath: detail.relPath,
          caption: "",
        },
        style: { width: 320 },
      };
      setNodes((nds) => [...nds, node]);
      persistNode(node);
    });
  }, [board.id, persistNode, screenToFlowPosition, setNodes]);

  useEffect(() => {
    return onBookdesk("bookdesk:add-diagram-card", (detail) => {
      if (!detail?.script) return;
      if (detail.boardId && detail.boardId !== board.id) return;

      // 带 nodeId 且画布上已存在该图解卡时（例如「重画图解」），原地替换并保留上一版以支持撤回。
      if (detail.nodeId) {
        const existingNode = nodesRef.current.find(
          (n) => n.id === detail.nodeId && n.type === "diagram",
        );
        if (existingNode) {
          const prevData = existingNode.data as { script?: DiagramScript; title?: string };
          setNodes((nds) =>
            nds.map((n) =>
              n.id === existingNode.id
                ? {
                    ...n,
                    data: {
                      ...n.data,
                      previousScript: prevData.script,
                      previousTitle: prevData.title,
                      title: detail.title || detail.script?.title || prevData.title || "手绘图解",
                      script: detail.script,
                      prompt: detail.prompt ?? "",
                      allowFuture: Boolean(detail.allowFuture),
                      repaired: Boolean(detail.repaired),
                    },
                  }
                : n,
            ),
          );
          emitBookdesk("bookdesk:diagram-card-added", {
            bookId: detail.bookId ?? null,
            updated: true,
          });
          return;
        }
      }

      const bookId = detail.bookId ?? "";
      const quote = detail.quote?.trim() ?? "";
      const location = detail.location ?? null;
      const excerpt =
        quote && bookId
          ? findExcerptNode(
              nodesRef.current.map((n) => ({
                id: n.id,
                type: n.type,
                data: n.data as {
                  quote?: string;
                  sourceBookId?: string | null;
                  quoteLocation?: { bookId?: string; cfi?: string | null } | null;
                  kind?: string;
                },
              })),
              bookId,
              quote,
              location?.cfi ?? null,
            )
          : null;
      const bookNode = bookId
        ? nodesRef.current.find(
            (n) => n.type === "book" && (n.data as { bookId?: string }).bookId === bookId,
          )
        : undefined;

      let base: { x: number; y: number };
      if (excerpt) {
        const excerptNode = nodesRef.current.find((n) => n.id === excerpt.id);
        base = excerptNode
          ? { x: excerptNode.position.x + 360, y: excerptNode.position.y }
          : { x: (bookNode?.position.x ?? 0) + 700, y: (bookNode?.position.y ?? 0) + 60 };
      } else if (bookNode) {
        base = { x: bookNode.position.x + 700, y: bookNode.position.y + 60 };
      } else {
        const center = screenToFlowPosition({
          x: window.innerWidth / 2,
          y: window.innerHeight / 2,
        });
        base = { x: center.x - 270, y: center.y - 185 };
      }

      const position = findFreePosition(nodesRef.current, base, { width: 540, height: 370 });
      const node: Node = {
        id: detail.nodeId || `diagram-${crypto.randomUUID()}`,
        type: "diagram",
        position,
        data: {
          title: detail.title || detail.script.title || "手绘图解",
          script: detail.script,
          prompt: detail.prompt ?? "",
          quote: quote || undefined,
          source: detail.source ?? "",
          sourceBookId: bookId || null,
          ...(detail.sourceBooks && detail.sourceBooks.length > 0
            ? { sourceBooks: detail.sourceBooks }
            : {}),
          ...(detail.sourceCardIds && detail.sourceCardIds.length > 0
            ? { sourceCardIds: detail.sourceCardIds }
            : {}),
          quoteLocation: location,
          allowFuture: Boolean(detail.allowFuture),
          repaired: Boolean(detail.repaired),
        },
        style: { width: 540 },
      };

      setNodes((nds) => [...nds, node]);
      const validSourceCards = (detail.sourceCardIds ?? []).filter((cid) =>
        nodesRef.current.some((n) => n.id === cid),
      );
      if (excerpt) {
        setEdges((eds) =>
          addEdge(
            {
              id: `e-${crypto.randomUUID()}`,
              source: excerpt.id,
              target: node.id,
              style: { stroke: "#b8b3a6", strokeWidth: 1.5 },
            },
            eds,
          ),
        );
      } else if (validSourceCards.length > 0 && validSourceCards.length <= 6) {
        setEdges((eds) => [
          ...eds,
          ...validSourceCards.map((cid) => ({
            id: `e-${crypto.randomUUID()}`,
            source: cid,
            target: node.id,
            style: { stroke: "#b8b3a6", strokeWidth: 1.35, strokeDasharray: "5 4" },
          })),
        ]);
      } else if (bookNode) {
        setEdges((eds) =>
          addEdge(
            {
              id: `e-${crypto.randomUUID()}`,
              source: bookNode.id,
              target: node.id,
              style: { stroke: "#b8b3a6", strokeWidth: 1.5 },
            },
            eds,
          ),
        );
      }
      emitBookdesk("bookdesk:diagram-card-added", { bookId: bookId || null });
    });
  }, [board.id, screenToFlowPosition, setEdges, setNodes]);

  useEffect(() => {
    return onBookdesk("bookdesk:query-board-cards", (detail) => {
      if (!detail?.onReply) return;
      const toSummary = (n: Node) => {
        const data = n.data as Record<string, unknown>;
        if (n.type === "character") {
          return {
            id: n.id,
            title: `人物：${String(data.name ?? "")}`,
            quote: "",
            body: String(data.description ?? ""),
            source: String(data.source ?? ""),
            bookId: String(data.bookId ?? ""),
          };
        }
        return {
          id: n.id,
          title: String(data.title ?? ""),
          quote: String(data.quote ?? ""),
          body: String(data.body ?? ""),
          source: String(data.source ?? ""),
          bookId: String(data.sourceBookId ?? ""),
        };
      };
      const eligible = nodesRef.current.filter(
        (n) => n.type === "text" || n.type === "character",
      );
      const all = eligible
        .map(toSummary)
        .filter((item) => item.title || item.quote || item.body);
      const selected = eligible
        .filter((n) => n.selected)
        .map(toSummary)
        .filter((item) => item.title || item.quote || item.body);
      detail.onReply({ selected, all });
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const stop = onBookdesk("bookdesk:layout-diagram-on-board", (detail) => {
      if (!detail?.script) return;
      if (detail.boardId && detail.boardId !== board.id) return;

      void import("../lib/diagram/toBoard").then(({ diagramToBoardGraph }) => {
        if (cancelled) return;
        const existingRects = nodesRef.current.map((n) => {
          const size = nodeSize(n);
          return { x: n.position.x, y: n.position.y, width: size.width, height: size.height };
        });
        const existingNodeRects: Record<string, { x: number; y: number; width: number; height: number }> = {};
        for (const n of nodesRef.current) {
          const size = nodeSize(n);
          existingNodeRects[n.id] = { x: n.position.x, y: n.position.y, width: size.width, height: size.height };
        }
        const anchorNode = detail.anchorNodeId
          ? nodesRef.current.find((n) => n.id === detail.anchorNodeId)
          : detail.bookId
            ? nodesRef.current.find(
                (n) => n.type === "book" && (n.data as { bookId?: string }).bookId === detail.bookId,
              )
            : undefined;
        let anchor: { x: number; y: number };
        if (anchorNode) {
          const s = nodeSize(anchorNode);
          anchor = { x: anchorNode.position.x + s.width + 72, y: anchorNode.position.y };
        } else {
          const center = screenToFlowPosition({
            x: window.innerWidth / 2,
            y: window.innerHeight / 2,
          });
          anchor = { x: center.x - 260, y: center.y - 160 };
        }

        const plan = diagramToBoardGraph(detail.script, {
          existingRects,
          existingNodeRects,
          sourceCardIds: detail.sourceCardIds,
          anchor,
          bookId: detail.bookId ?? null,
          source: detail.source ?? "",
          quoteLocation: detail.quoteLocation ?? null,
        });
        if (plan.nodes.length === 0) return;

        // 清理上一批落位定时器
        for (const timer of graphBatchTimers.current) window.clearTimeout(timer);
        graphBatchTimers.current = [];

        const createdNodeIds = plan.nodes.map((n) => n.id);
        const createdEdgeIds = plan.edges.map((e) => e.id);

        // 依次落位卡片（每张间隔 80ms），落完再连接带标签箭头，产生“在书桌上边想边铺”的轻量节奏。
        plan.nodes.forEach((node, index) => {
          const timer = window.setTimeout(() => {
            setNodes((nds) => (nds.some((n) => n.id === node.id) ? nds : [...nds, node]));
            persistNode(node);
          }, index * 80);
          graphBatchTimers.current.push(timer);
        });

        const edgeTimer = window.setTimeout(() => {
          if (plan.edges.length > 0) {
            setEdges((eds) => {
              const existingIds = new Set(eds.map((e) => e.id));
              return [...eds, ...plan.edges.filter((e) => !existingIds.has(e.id))];
            });
          }
          void setCenter(
            plan.bounds.x + plan.bounds.width / 2,
            plan.bounds.y + plan.bounds.height / 2,
            { zoom: 0.9, duration: 380 },
          );
        }, plan.nodes.length * 80 + 40);
        graphBatchTimers.current.push(edgeTimer);

        setRecentGraphBatch({
          nodeIds: createdNodeIds,
          edgeIds: createdEdgeIds,
          count: plan.nodes.length,
        });
        const expireTimer = window.setTimeout(() => {
          setRecentGraphBatch((cur) =>
            cur && cur.nodeIds[0] === createdNodeIds[0] ? null : cur,
          );
        }, 15000);
        graphBatchTimers.current.push(expireTimer);

        emitBookdesk("bookdesk:diagram-board-laid", {
          count: plan.nodes.length,
          edges: plan.edges.length,
        });
      });
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [board.id, persistNode, screenToFlowPosition, setCenter, setEdges, setNodes]);

  const undoRecentGraphBatch = useCallback(async () => {
    if (!recentGraphBatch) return;
    const { nodeIds, edgeIds } = recentGraphBatch;
    for (const timer of graphBatchTimers.current) window.clearTimeout(timer);
    graphBatchTimers.current = [];
    setRecentGraphBatch(null);
    const idSet = new Set(nodeIds);
    const edgeSet = new Set(edgeIds);
    const targets = nodesRef.current.filter((n) => idSet.has(n.id));
    setNodes((nds) => nds.filter((n) => !idSet.has(n.id)));
    setEdges((eds) =>
      eds.filter((e) => !edgeSet.has(e.id) && !idSet.has(e.source) && !idSet.has(e.target)),
    );
    for (const node of targets) {
      const cardId = (node.data as { cardId?: string }).cardId;
      if (typeof cardId === "string") {
        void Notes.deleteCard(cardId).catch(() => {});
      }
    }
  }, [recentGraphBatch, setEdges, setNodes]);

  useEffect(() => {
    return onBookdesk("bookdesk:update-node", (detail) => {
      if (!detail?.nodeId || !detail.patch) return;
      const node = nodesRef.current.find((n) => n.id === detail.nodeId);
      if (!node) return;
      const patch = { ...detail.patch };
      if (node.type === "image" && typeof patch.imageRelPath === "string" && typeof patch.src !== "string") {
        const name = patch.imageRelPath.split("/").pop() ?? "";
        if (name) patch.src = imageSrc(name);
      }
      const next: Node = { ...node, data: { ...node.data, ...patch } };
      setNodes((nds) => nds.map((n) => (n.id === detail.nodeId ? next : n)));
      persistNode(next);
    });
  }, [persistNode, setNodes]);

  const beforeDelete = useCallback(async ({ nodes: deletedNodes, edges: deletedEdges }: { nodes: Node[]; edges: Edge[] }) => {
    const accepted: Node[] = [];
    let failed = false;
    for (const node of deletedNodes) {
      try {
        const cardId = (node.data as { cardId?: string }).cardId;
        if (typeof cardId === "string") await Notes.deleteCard(cardId);
        if (node.type === "character") {
          const characterId = (node.data as { characterId?: string }).characterId;
          if (typeof characterId === "string") await Characters.delete(characterId);
        }
        accepted.push(node);
      } catch {
        failed = true;
      }
    }
    if (!failed) return true;
    onSaveError("部分卡片未能删除，已保留在画布上；请稍后重试。");
    // 多选时只移除实体确实删掉的节点，失败节点及其连线继续保留。
    const acceptedIds = new Set(accepted.map((node) => node.id));
    const rejectedIds = new Set(deletedNodes.filter((node) => !acceptedIds.has(node.id)).map((node) => node.id));
    return {
      nodes: accepted,
      edges: deletedEdges.filter((edge) => !rejectedIds.has(edge.source) && !rejectedIds.has(edge.target)),
    };
  }, [onSaveError]);

  useEffect(() => {
    return onBookdesk("bookdesk:delete-node", (detail) => {
      if (!detail?.nodeId || !nodesRef.current.some((n) => n.id === detail.nodeId)) return;
      void deleteElements({ nodes: [{ id: detail.nodeId }] });
    });
  }, [deleteElements]);

  useEffect(() => {
    return onBookdesk("bookdesk:book-progress", (detail) => {
      if (!detail?.cfi) return;
      if (!detail.nodeId && !detail.bookId) return;
      // 书卡自己翻页时带 nodeId；全屏阅读翻页只带 bookId，
      // 这里把同一本书的书卡一起更新，回到书桌时位置就是新的。
      setNodes((nds) => {
        let changed = false;
        const next = nds.map((n) => {
          const data = n.data as Record<string, unknown>;
          const match = detail.nodeId
            ? n.id === detail.nodeId
            : n.type === "book" && data.bookId === detail.bookId;
          if (!match || data.cfi === detail.cfi) return n;
          changed = true;
          return {
            ...n,
            data: {
              ...data,
              cfi: detail.cfi,
              spineIndex: detail.spineIndex,
              percent: detail.percent,
            },
          };
        });
        return changed ? next : nds;
      });
    });
  }, [setNodes]);

  const handleMoveEnd = useCallback(
    (_: unknown, viewport: Viewport) => {
      viewportRef.current = viewport;
      scheduleSave();
    },
    [scheduleSave],
  );

  const [showMiniMap, setShowMiniMap] = useState<boolean>(() => loadMiniMapPref());
  const toggleMiniMap = useCallback(() => {
    setShowMiniMap((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(MINIMAP_PREF_KEY, next ? "1" : "0");
      } catch {
        /* 忽略存储异常 */
      }
      return next;
    });
  }, []);

  // 书架编辑书名或作者后，同步更新当前画布上对应的书卡标题与作者。
  useEffect(() => {
    return onBookdesk("bookdesk:book-updated", (detail) => {
      if (!detail?.bookId) return;
      setNodes((nds) => {
        let changed = false;
        const next = nds.map((n) => {
          if (n.type !== "book") return n;
          const data = n.data as { bookId?: string; title?: string; author?: string | null };
          if (data.bookId !== detail.bookId) return n;
          if (data.title === detail.title && (data.author ?? null) === detail.author) return n;
          changed = true;
          return {
            ...n,
            data: { ...data, title: detail.title, author: detail.author },
          };
        });
        return changed ? next : nds;
      });
    });
  }, [setNodes]);

  const sectionDragRef = useRef<{
    id: string;
    lastX: number;
    lastY: number;
    children: Set<string>;
  } | null>(null);

  const handleNodeDragStart = useCallback((_: unknown, node: Node) => {
    if (node.type !== "section") {
      sectionDragRef.current = null;
      return;
    }
    const contained = findContainedNodeIds(node, nodesRef.current, nodeSize);
    const unselectedContained = contained.filter(
      (cid) => !nodesRef.current.find((n) => n.id === cid)?.selected,
    );
    sectionDragRef.current = {
      id: node.id,
      lastX: node.position.x,
      lastY: node.position.y,
      children: new Set(unselectedContained),
    };
  }, []);

  const handleNodeDrag = useCallback(
    (_: unknown, node: Node) => {
      const drag = sectionDragRef.current;
      if (!drag || drag.id !== node.id) return;
      const dx = node.position.x - drag.lastX;
      const dy = node.position.y - drag.lastY;
      drag.lastX = node.position.x;
      drag.lastY = node.position.y;
      if ((dx === 0 && dy === 0) || drag.children.size === 0) return;
      setNodes((nds) =>
        nds.map((n) =>
          drag.children.has(n.id)
            ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } }
            : n,
        ),
      );
    },
    [setNodes],
  );

  const handleNodeDragStop = useCallback(() => {
    sectionDragRef.current = null;
  }, []);

  const cardReaderSettings = useMemo<ReadingSettings | undefined>(() => {
    if (!readerSettings) return undefined;
    const theme = darkMode
      ? "night"
      : readerSettings.theme === "night"
        ? "paper"
        : readerSettings.theme;
    return {
      theme,
      fontSize: 15,
      lineHeight: 1.8,
      columnWidth: 640,
      vertical: false,
      convert: readerSettings.convert,
      zen: false,
      spread: false,
      fontFamily: readerSettings.fontFamily,
    };
  }, [darkMode, readerSettings]);

  // 选中的书就是「当前书」；摘录卡据此决定要不要标成「他书」的蓝色。
  const activeBookId = useMemo(() => {
    const book = nodes.find((n) => n.type === "book" && n.selected);
    return (book?.data as { bookId?: string } | undefined)?.bookId ?? null;
  }, [nodes]);

  // 菜单「显示 → 全屏阅读」优先打开当前选中的书。
  useEffect(() => {
    emitBookdesk("bookdesk:active-book", { bookId: activeBookId });
  }, [activeBookId]);

  return (
    <div className="canvas-wrap">
      <ActiveBookContext.Provider value={activeBookId}>
      <BookCardSettingsContext.Provider value={cardReaderSettings}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStart={handleNodeDragStart}
        onNodeDrag={handleNodeDrag}
        onNodeDragStop={handleNodeDragStop}
        onConnect={onConnect}
        onBeforeDelete={beforeDelete}
        nodeTypes={nodeTypes}
        defaultViewport={initialViewport}
        fitView={!hasStoredViewport}
        fitViewOptions={FIT_VIEW_OPTIONS}
        minZoom={0.2}
        maxZoom={2.4}
        panOnDrag={tool === "pan" ? true : PAN_ON_DRAG_BUTTONS}
        selectionOnDrag={tool === "select"}
        selectionMode={SelectionMode.Partial}
        nodesConnectable={tool === "connect" || tool === "select"}
        proOptions={PRO_OPTIONS}
        defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
        deleteKeyCode={DELETE_KEY_CODE}
        onMoveEnd={handleMoveEnd}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={22}
          size={1.4}
          color={darkMode ? "#33362f" : "#d8d4c9"}
        />
        {showMiniMap ? (
          <MiniMap
            className="canvas-minimap"
            position="bottom-right"
            pannable
            zoomable
            nodeColor={(node) => miniMapNodeColor(node, Boolean(darkMode))}
            maskColor={darkMode ? "rgba(20, 21, 19, 0.58)" : "rgba(245, 244, 240, 0.65)"}
          />
        ) : null}
        <ZoomBar
          canUndo={historyState.canUndo}
          canRedo={historyState.canRedo}
          showMiniMap={showMiniMap}
          onUndo={undoBoard}
          onRedo={redoBoard}
          onToggleMiniMap={toggleMiniMap}
        />
      </ReactFlow>
      </BookCardSettingsContext.Provider>
      </ActiveBookContext.Provider>

      {recentGraphBatch ? (
        <div className="graph-undo-bar" role="status">
          <span>已铺出 {recentGraphBatch.count} 张可编辑卡片</span>
          <button
            type="button"
            className="graph-undo-btn"
            onClick={() => void undoRecentGraphBatch()}
          >
            <Undo2 size={13} />
            撤销本次铺图
          </button>
        </div>
      ) : null}

      {nodes.length === 0 ? (
        <div className="canvas-empty">
          <div className="canvas-empty-card">
            <h2>{hasBooks ? "把书放到画布上" : "还没有书"}</h2>
            <p>
              {hasBooks
                ? "从书架选一本书，或导入新的电子书，在画布上阅读、划线、写卡片。"
                : "添加你拥有的电子书（EPUB、MOBI、AZW3）：购买的、有权使用的、公版的，或自己制作的学习材料。"}
            </p>
            <div className="canvas-empty-actions">
              {hasBooks ? (
                <button className="primary-button" onClick={onOpenLibrary}>
                  <Library size={16} />
                  从书架添加
                </button>
              ) : null}
              <button className={hasBooks ? "pill-button" : "primary-button"} onClick={onAddBook}>
                <BookPlus size={16} />
                添加书籍
              </button>
            </div>
            <span className="canvas-empty-hint">也可以把 EPUB、MOBI、AZW3 文件直接拖进窗口</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const CanvasBoard = memo(function CanvasBoard(props: Props) {
  return (
    <ReactFlowProvider>
      <BoardCanvas {...props} />
    </ReactFlowProvider>
  );
});

export default CanvasBoard;
