import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { event as appEvent, onFileDrop } from "mygo-runtime";
import type { Edge, Node, Viewport } from "@xyflow/react";
import TopBar, { type BoardOption } from "./components/TopBar";
import Toolbar, { type Tool } from "./components/Toolbar";
import CanvasBoard, { markBoardDeleted, restoreBoardSaving, type CanvasBoardHandle } from "./components/CanvasBoard";
import type { CanvasLabHandle } from "./components/canvas-lab/CanvasLab";
import type { LegacyCanvasSnapshot } from "./lib/canvasLab";
import LibraryDrawer, { type LibraryBook } from "./components/LibraryDrawer";
import Sidebar from "./components/Sidebar";
import ExcerptsPanel from "./components/ExcerptsPanel";
import SearchPanel from "./components/SearchPanel";
import ChatPanel, { type ChatTarget } from "./components/ChatPanel";
import AskPanel, { type AskRequest } from "./components/AskPanel";
import SettingsPanel from "./components/SettingsPanel";
import ImageGenPanel from "./components/ImageGenPanel";
import LookupPanel, { type LookupRequest } from "./components/LookupPanel";
import ShareCardDialog from "./components/ShareCardDialog";
import BookExportDialog from "./components/BookExportDialog";
import ReaderView, { type ReaderBook } from "./components/reader/ReaderView";
import type { ReaderProgress } from "./components/reader/useEpubReader";
import { DEFAULT_READER_SETTINGS } from "./components/reader/settings";
import type { SearchHit } from "./lib/search";
import type { BookLocation, Highlight } from "./types";
import { Board, Library, Notes, Reading, events, type ReadingSettings } from "./mygo";
import { parseEdges, parseNodes, parseViewport } from "./lib/board";
import { REVEAL_EVENT, type RevealTarget } from "./lib/reveal";
import { EXPORT_BOOK_EVENT, SHARE_CARD_EVENT, type ShareCardRequest } from "./lib/share";
import { createAutosave, flushOnLeave } from "./lib/autosave";
import { workspaceLayout, type CompanionKind, type WorkspaceChrome, type WorkspaceTab } from "./lib/canvasWorkspace";

type Toast = { id: string; message: string; kind: "info" | "error" };
const ExperimentalCanvas = import.meta.env.DEV ? lazy(() => import("./components/canvas-lab/CanvasLab")) : null;

interface BoardState {
  nodes: Node[];
  edges: Edge[];
  viewport: Viewport;
  stored: boolean;
}

interface ReaderSession {
  book: ReaderBook;
  initialCfi: string | null;
  initialSpineIndex: number;
  initialPercent: number;
  initialReveal: RevealTarget | null;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function fileName(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

function syncBookCard(bookId: string, cfi: string) {
  // 等全屏阅读卸载或替换后再通知书卡，避免两个引擎同时跳转。
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent("bookdesk:sync-position", {
      detail: { bookId, cfi },
    }));
  }, 0);
}

export default function App() {
  const [tool, setTool] = useState<Tool>("select");
  const [books, setBooks] = useState<LibraryBook[]>([]);
  const [board, setBoard] = useState<{ id: string; name: string } | null>(null);
  const [boards, setBoards] = useState<BoardOption[]>([]);
  const [boardState, setBoardState] = useState<BoardState | null>(null);
  const [lab, setLab] = useState<{ boardId: string; source: LegacyCanvasSnapshot } | null>(null);
  const [labTab, setLabTab] = useState<WorkspaceTab>(null);
  const [companionKind, setCompanionKind] = useState<CompanionKind>("ask");
  const [labChrome, setLabChrome] = useState<WorkspaceChrome>({ status: "saved", pages: [], currentPageId: "" });
  const [requestedPanelWidth, setRequestedPanelWidth] = useState<number | null>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(1440);
  const appRef = useRef<HTMLDivElement>(null);
  const boardController = useRef<CanvasBoardHandle | null>(null);
  const labController = useRef<CanvasLabHandle | null>(null);
  const enteringLab = useRef(false);
  const boardLoadRequest = useRef(0);
  const latestReading = useRef(new Map<string, { cfi: string; spineIndex?: number; percent?: number }>());
  const pendingCardSync = useRef(new Map<string, { cfi: string; spineIndex?: number; percent?: number }>());
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [excerptsOpen, setExcerptsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [imageGenOpen, setImageGenOpen] = useState(false);
  const [chatTarget, setChatTarget] = useState<ChatTarget | null>(null);
  const [askRequest, setAskRequest] = useState<AskRequest | null>(null);
  const [lookup, setLookup] = useState<LookupRequest | null>(null);
  const [shareRequest, setShareRequest] = useState<ShareCardRequest | null>(null);
  const [exportBookId, setExportBookId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [highlightCount, setHighlightCount] = useState(0);
  const [boardBookIds, setBoardBookIds] = useState<string[]>([]);
  const [importing, setImporting] = useState<{ done: number; total: number; title: string } | null>(
    null,
  );
  // 全屏阅读与书桌共用同一份书、划线、进度；reader 非空时盖住主区域。
  const [reader, setReader] = useState<ReaderSession | null>(null);
  const readerSessionRef = useRef<ReaderSession | null>(null);
  readerSessionRef.current = reader;
  const workspaceRef = useRef({ lab, tab: labTab, kind: companionKind, reader: !!reader, boardId: board?.id });
  workspaceRef.current = { lab, tab: labTab, kind: companionKind, reader: !!reader, boardId: board?.id };
  const dockedCompanions = !!lab && !reader;
  const layout = workspaceLayout(workspaceWidth, sidebarOpen, !!labTab, requestedPanelWidth);
  useEffect(() => {
    const root = appRef.current;
    if (!root) return;
    const update = () => { if (root.clientWidth > 0) setWorkspaceWidth(root.clientWidth); };
    update();
    const observer = new ResizeObserver(update); observer.observe(root);
    return () => observer.disconnect();
  }, []);
  const dismissCompanion = useCallback((kind: CompanionKind) => {
    const current = workspaceRef.current;
    if (current.lab && !current.reader) {
      if (current.tab === "companion" && current.kind === kind) setLabTab(null);
      return;
    }
    if (kind === "chat") setChatTarget(null);
    if (kind === "ask") setAskRequest(null);
    if (kind === "image") setImageGenOpen(false);
  }, []);
  const showImageGenerator = useCallback(() => {
    setSettingsOpen(false); setImageGenOpen(true); setCompanionKind("image");
    if (workspaceRef.current.lab && !workspaceRef.current.reader) setLabTab("companion");
  }, []);
  const [lastBookId, setLastBookId] = useState<string | null>(null);
  const [activeBookId, setActiveBookId] = useState<string | null>(null);
  const [readerSettings, setReaderSettings] =
    useState<ReadingSettings>(DEFAULT_READER_SETTINGS);
  const [readerSettingsReady, setReaderSettingsReady] = useState(false);
  const readerProgressRef = useRef<ReaderProgress | null>(null);
  const readerSettingsRef = useRef<ReadingSettings>(DEFAULT_READER_SETTINGS);
  const openingReaderRef = useRef(false);
  const restoredReaderRef = useRef(false);
  const deletingBoards = useRef(new Set<string>());
  const toastTimers = useRef<number[]>([]);

  const toast = useCallback((message: string, kind: Toast["kind"] = "info") => {
    const id = crypto.randomUUID();
    setToasts((list) => [...list, { id, message, kind }]);
    const timer = window.setTimeout(
      () => setToasts((list) => list.filter((t) => t.id !== id)),
      kind === "error" ? 6500 : 3200,
    );
    toastTimers.current.push(timer);
  }, []);

  const saveError = useCallback((message: string) => toast(message, "error"), [toast]);
  const enterCanvasLab = useCallback(async () => {
    const controller = boardController.current;
    if (!ExperimentalCanvas || !controller || !board || enteringLab.current) return;
    enteringLab.current = true;
    try {
      const source = await controller.capture();
      if (boardController.current !== controller) return;
      setLab({ boardId: board.id, source });
      setLabTab(null);
      setLabChrome({ status: "saved", pages: [], currentPageId: "" });
      if (workspaceWidth < 1400) setSidebarOpen(false);
      setTool("select");
    } catch (error) { saveError(errorText(error)); }
    finally { enteringLab.current = false; }
  }, [board, saveError, workspaceWidth]);
  const leaveCanvasLab = useCallback(async () => {
    if (labController.current && !(await labController.current.flush())) return;
    if (!lab) return;
    setBoardState({
      ...lab.source,
      nodes: lab.source.nodes.map((node) => {
        const progress = node.type === "book" ? latestReading.current.get(String(node.data.bookId)) : undefined;
        return progress ? { ...node, data: { ...node.data, ...progress } } : node;
      }),
      stored: true,
    });
    setLab(null);
    setLabTab(null);
  }, [lab]);
  const settingsAutosave = useMemo(
    () => createAutosave(
      Reading.saveSettings,
      () => saveError("阅读设置未能保存，请稍后重试。"),
      200,
    ),
    [saveError],
  );

  useEffect(() => {
    return () => {
      for (const timer of toastTimers.current) window.clearTimeout(timer);
    };
  }, []);

  const refreshBooks = useCallback(async () => {
    try {
      const list = await Library.list();
      setBooks(
        list.map((b) => ({
          id: b.id,
          title: b.title,
          author: b.author,
          coverRelPath: b.coverRelPath,
          collection: b.collection,
        })),
      );
    } catch (err) {
      toast(`读取书架失败：${errorText(err)}`, "error");
    }
  }, [toast]);

  const refreshHighlights = useCallback(async () => {
    try {
      const list = await Notes.listHighlights(null);
      // 摘录是整座书桌的，不跟着当前画布变；否则别的画布上的划线会「看不到」。
      setHighlightCount(list.length);
    } catch {
      /* 统计失败不影响阅读 */
    }
  }, []);

  useEffect(() => {
    void refreshBooks();
  }, [refreshBooks]);

  useEffect(() => {
    void refreshHighlights();
  }, [refreshHighlights]);

  // 阅读设置是全局的，启动时读一次；读不到就用默认值。
  useEffect(() => {
    let cancelled = false;
    void Reading.getSettings()
      .then((settings) => {
        if (cancelled) return;
        readerSettingsRef.current = settings;
        setReaderSettings(settings);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReaderSettingsReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => flushOnLeave(() => void settingsAutosave.flush()), [settingsAutosave]);

  // 设置改动即时生效，写库稍微合并一下，避免连点字号时频繁落盘。
  const updateReaderSettings = useCallback((patch: Partial<ReadingSettings>) => {
    const next = { ...readerSettingsRef.current, ...patch };
    readerSettingsRef.current = next;
    setReaderSettings(next);
    settingsAutosave.schedule(next);
  }, [settingsAutosave]);

  useEffect(() => {
    const onChanged = () => void refreshHighlights();
    const onBooks = (event: Event) => {
      const ids = (event as CustomEvent).detail?.bookIds;
      if (!Array.isArray(ids)) return;
      setBoardBookIds((prev) =>
        prev.length === ids.length && prev.every((v, i) => v === ids[i]) ? prev : ids,
      );
    };
    window.addEventListener("bookdesk:highlights-changed", onChanged);
    window.addEventListener("bookdesk:board-books", onBooks);
    return () => {
      window.removeEventListener("bookdesk:highlights-changed", onChanged);
      window.removeEventListener("bookdesk:board-books", onBooks);
    };
  }, [refreshHighlights]);

  const refreshBoards = useCallback(async () => {
    try {
      const list = await Board.list();
      setBoards(list.map((b) => ({ id: b.id, name: b.name, folder: b.folder })));
    } catch {
      /* 列表刷新失败不影响当前画布 */
    }
  }, []);

  const openBoard = useCallback(async (id: string) => {
    if (labController.current && !(await labController.current.flush())) return false;
    const request = ++boardLoadRequest.current;
    const full = await Board.load(id);
    if (!full) return false;
    const nodes = parseNodes(full.nodesJson);
    const progress = new Map<string, { cfi: string; spineIndex?: number; percent?: number }>();
    const bookIds = new Set(nodes.filter((node) => node.type === "book")
      .map((node) => String(node.data.bookId ?? "")).filter(Boolean));
    await Promise.all([...bookIds].map(async (bookId) => {
      try {
        const stored = latestReading.current.get(bookId) ?? await Reading.getProgress(bookId);
        const saved = latestReading.current.get(bookId) ?? stored;
        if (saved?.cfi) progress.set(bookId, { cfi: saved.cfi, spineIndex: saved.spineIndex, percent: saved.percent });
      } catch { /* 进度暂不可读时保留布局中的位置。 */ }
    }));
    if (request !== boardLoadRequest.current) return true;
    const edges = parseEdges(full.edgesJson);
    setBoard({ id: full.id, name: full.name });
    setLab(null);
    setLabTab(null);
    setBoardState({
      nodes: nodes.map((node) => {
        const saved = node.type === "book" ? progress.get(String(node.data.bookId)) : undefined;
        return saved ? { ...node, data: { ...node.data, ...saved } } : node;
      }),
      edges,
      viewport: parseViewport(full.viewportJson),
      stored: nodes.length > 0 || edges.length > 0,
    });
    return true;
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const summaries = await Board.list();
        const target = summaries[0] ?? (await Board.create("我的画布"));
        if (cancelled) return;
        setBoards(
          summaries.length > 0
            ? summaries.map((b) => ({ id: b.id, name: b.name, folder: b.folder }))
            : [{ id: target.id, name: target.name, folder: null }],
        );
        const ok = await openBoard(target.id);
        if (!ok && !cancelled) throw new Error("画布不存在");
      } catch (err) {
        if (cancelled) return;
        toast(`无法打开画布：${errorText(err)}`, "error");
        setBoard({ id: "local", name: "我的画布" });
        setBoardState({ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 }, stored: false });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [openBoard, toast]);

  const switchBoard = useCallback(
    async (id: string) => {
      if (board?.id === id) return;
      try {
        const ok = await openBoard(id);
        if (!ok) throw new Error("画布不存在");
        setChatTarget(null);
        void refreshBoards();
      } catch (err) {
        toast(`切换画布失败：${errorText(err)}`, "error");
      }
    },
    [board?.id, openBoard, refreshBoards, toast],
  );

  const createBoard = useCallback(async () => {
    try {
      const created = await Board.create(`画布 ${boards.length + 1}`);
      await refreshBoards();
      await openBoard(created.id);
      setChatTarget(null);
    } catch (err) {
      toast(`新建画布失败：${errorText(err)}`, "error");
    }
  }, [boards.length, openBoard, refreshBoards, toast]);

  const renameBoard = useCallback(
    async (id: string, name: string) => {
      try {
        const updated = await Board.rename(id, name);
        setBoards((list) => list.map((b) => (b.id === id ? { ...b, name: updated.name } : b)));
        setBoard((cur) => (cur && cur.id === id ? { ...cur, name: updated.name } : cur));
      } catch (err) {
        toast(`重命名失败：${errorText(err)}`, "error");
      }
    },
    [toast],
  );

  const deleteBoard = useCallback(
    async (id: string) => {
      if (deletingBoards.current.has(id)) return;
      deletingBoards.current.add(id);
      let deleted = false;
      try {
        // 先标记，避免被删画布卸载时的最后一次保存又把它写回数据库。
        markBoardDeleted(id);
        await Board.delete(id);
        deleted = true;
        const rest = boards.filter((b) => b.id !== id);
        setBoards(rest);
        if (board?.id === id) {
          const next = rest[0];
          if (next) {
            await openBoard(next.id);
          } else {
            const created = await Board.create("我的画布");
            setBoards([{ id: created.id, name: created.name, folder: null }]);
            await openBoard(created.id);
          }
          setChatTarget(null);
        }
      } catch (err) {
        if (!deleted) restoreBoardSaving(id);
        toast(`删除画布失败：${errorText(err)}`, "error");
      } finally {
        deletingBoards.current.delete(id);
      }
    },
    [board?.id, boards, openBoard, toast],
  );

  useEffect(() => {
    const stop = events.libraryImportProgress.on((payload) => {
      setImporting(payload);
      if (payload.total > 0 && payload.done >= payload.total) {
        window.setTimeout(() => setImporting(null), 900);
      }
    });
    return stop;
  }, []);

  const addBookToBoard = useCallback((book: LibraryBook) => {
    window.dispatchEvent(
      new CustomEvent("bookdesk:add-book", {
        detail: { bookId: book.id, title: book.title, author: book.author },
      }),
    );
  }, []);

  const setBookCollection = useCallback(
    (bookId: string, collection: string) => {
      void Library.setCollection(bookId, collection)
        .then(() => refreshBooks())
        .catch((err) => toast(`移动失败：${errorText(err)}`, "error"));
    },
    [refreshBooks, toast],
  );

  const setBoardFolder = useCallback(
    (boardId: string, folder: string) => {
      void Board.setFolder(boardId, folder)
        .then(() => refreshBoards())
        .catch((err) => toast(`移动失败：${errorText(err)}`, "error"));
    },
    [refreshBoards, toast],
  );

  const openReader = useCallback(
    async (bookId: string, cfi?: string | null, reveal?: RevealTarget | null) => {
      if (openingReaderRef.current) return;
      const book = books.find((b) => b.id === bookId);
      if (!book) return;
      openingReaderRef.current = true;
      try {
        const explicitCfi = cfi ?? reveal?.cfi ?? null;
        let initialCfi = explicitCfi;
        let initialSpineIndex = 0;
        let initialPercent = 0;
        const applyProgress = (progress: { cfi?: string | null; spineIndex?: number; percent?: number } | null) => {
          if (!progress) return;
          if (progress.cfi) initialCfi = progress.cfi;
          initialSpineIndex = progress.spineIndex ?? 0;
          initialPercent = progress.percent ?? 0;
        };
        // 书卡刚翻页时，最新 CFI 可能还在 300ms 的保存防抖队列里。
        // 全屏刚退出时，书卡同步中的中间 relocation 也不能盖过退出位置。
        const pending = pendingCardSync.current.get(bookId) ?? null;
        if (!explicitCfi) applyProgress(pending ?? latestReading.current.get(bookId) ?? null);
        try {
          const progress = await Reading.getProgress(bookId);
          // 等待数据库时可能又有新翻页；显式搜索/摘录目标始终优先。
          if (explicitCfi) {
            initialSpineIndex = progress?.spineIndex ?? 0;
            initialPercent = progress?.percent ?? 0;
          } else {
            applyProgress(pending ?? latestReading.current.get(bookId) ?? progress);
          }
        } catch {
          /* 没有进度就从开头读 */
        }
        const outgoing = readerSessionRef.current;
        const outgoingProgress = outgoing && outgoing.book.id !== bookId
          ? readerProgressRef.current ?? latestReading.current.get(outgoing.book.id)
          : null;
        readerProgressRef.current = null;
        setLibraryOpen(false);
        setSearchOpen(false);
        setSettingsOpen(false);
        // 伴读面板跟着书走：换一本书时关掉上一本的对话和问答，同一本书则保留。
        setChatTarget((current) => (current && current.bookId !== bookId ? null : current));
        setAskRequest((current) =>
          current && current.bookId !== bookId ? null : current,
        );
        setReader({
          book: { id: book.id, title: book.title, author: book.author },
          initialCfi,
          initialSpineIndex,
          initialPercent,
          initialReveal: reveal ?? null,
        });
        if (outgoing && outgoingProgress?.cfi) {
          pendingCardSync.current.set(outgoing.book.id, outgoingProgress);
          syncBookCard(outgoing.book.id, outgoingProgress.cfi);
        }
        setLastBookId(book.id);
        void Reading.setLastMode("reader").catch(() => {});
        void Reading.setLastBook(book.id).catch(() => {});
      } finally {
        openingReaderRef.current = false;
      }
    },
    [books],
  );

  // 把「打开某本书并跳到某个位置」收成一条路：搜索结果、摘录、
  // 卡片上的「回到书里」都走这里，免得三处各写一份。
  const revealInBook = useCallback(
    (bookId: string, title: string, author: string | null, reveal: RevealTarget) => {
      if (reader) {
        if (reader.book.id === bookId) {
          window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: reveal }));
        } else {
          void openReader(bookId, reveal.cfi ?? null, reveal);
        }
        return;
      }
      if (lab) {
        window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: reveal }));
        return;
      }
      if (boardBookIds.includes(bookId)) {
        window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: reveal }));
        return;
      }
      window.dispatchEvent(
        new CustomEvent("bookdesk:add-book", {
          detail: { bookId, title, author, reveal },
        }),
      );
    },
    [boardBookIds, lab, openReader, reader],
  );

  // 搜索结果：书桌里放下并定位；阅读模式里打开对应书的全屏并跳过去。
  const openSearchHit = useCallback(
    (hit: SearchHit, occurrence: number, query: string) => {
      setSearchOpen(false);
      const reveal: RevealTarget = {
        bookId: hit.bookId,
        href: hit.location.href,
        spineIndex: hit.location.spineIndex,
        query,
        occurrence,
      };
      const book = books.find((b) => b.id === hit.bookId);
      revealInBook(hit.bookId, hit.title, book?.author ?? null, reveal);
    },
    [books, revealInBook],
  );

  // 摘录：书桌里放下并定位；阅读模式里打开对应书的全屏并跳过去。
  const openHighlight = useCallback(
    (highlight: Highlight) => {
      setExcerptsOpen(false);
      const reveal: RevealTarget = {
        bookId: highlight.bookId,
        href: highlight.location.href ?? null,
        spineIndex: highlight.location.spineIndex,
        query: "",
        occurrence: 0,
        cfi: highlight.location.cfi ?? null,
      };
      const book = books.find((b) => b.id === highlight.bookId);
      revealInBook(highlight.bookId, book?.title ?? "这本书", book?.author ?? null, reveal);
    },
    [books, revealInBook],
  );

  // 卡片上的「回到书里」：按章节和划线原文定位。
  const openBookLocation = useCallback(
    (bookId: string, quote: string, location: BookLocation) => {
      const reveal: RevealTarget = {
        bookId,
        href: location.href ?? null,
        spineIndex: location.spineIndex,
        query: quote,
        occurrence: 0,
        cfi: location.cfi ?? null,
      };
      const book = books.find((b) => b.id === bookId);
      revealInBook(bookId, book?.title ?? "这本书", book?.author ?? null, reveal);
    },
    [books, revealInBook],
  );

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | { bookId?: string; quote?: string; location?: BookLocation }
        | undefined;
      if (!detail?.bookId || !detail.location) return;
      openBookLocation(detail.bookId, detail.quote ?? "", detail.location);
    };
    window.addEventListener("bookdesk:open-quote-location", handler);
    return () => window.removeEventListener("bookdesk:open-quote-location", handler);
  }, [openBookLocation]);

  const toggleExcerpts = useCallback(() => {
    setLibraryOpen(false);
    setSearchOpen(false);
    setSettingsOpen(false);
    setChatTarget(null);
    setAskRequest(null);
    setExcerptsOpen((v) => !v);
  }, []);

  const toggleSearch = useCallback(() => {
    setLibraryOpen(false);
    setExcerptsOpen(false);
    setSettingsOpen(false);
    setChatTarget(null);
    setAskRequest(null);
    setSearchOpen((v) => !v);
  }, []);

  const closeReader = useCallback(() => {
    if (!reader) return;
    const progress = readerProgressRef.current;
    readerProgressRef.current = null;
    setReader(null);
    void Reading.setLastMode("desk").catch(() => {});
    if (progress?.cfi) {
      pendingCardSync.current.set(progress.bookId, progress);
      syncBookCard(progress.bookId, progress.cfi);
    }
  }, [reader]);

  const handleReaderProgress = useCallback((progress: ReaderProgress) => {
    readerProgressRef.current = progress;
    window.dispatchEvent(
      new CustomEvent("bookdesk:book-progress", { detail: progress }),
    );
  }, []);

  // 书卡和全屏阅读翻页时都往这里报进度；写库前稍微合并一下。
  useEffect(() => {
    const savers = new Map<string, ReturnType<typeof createAutosave<Parameters<typeof Reading.saveProgress>[0]>>>();
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | {
            bookId?: string;
            nodeId?: string;
            cfi?: string;
            spineIndex?: number;
            percent?: number;
            chapter?: string;
            fromCardSync?: boolean;
          }
        | undefined;
      if (!detail?.bookId || !detail.cfi) return;
      const bookId = detail.bookId;
      const pending = pendingCardSync.current.get(bookId);
      // 同步全屏位置产生的书卡事件不是用户的新阅读位置；主动翻页才重新接管。
      if (pending && detail.nodeId && detail.fromCardSync) return;
      if (pending) pendingCardSync.current.delete(bookId);
      latestReading.current.set(bookId, { cfi: detail.cfi, spineIndex: detail.spineIndex, percent: detail.percent });
      let saver = savers.get(bookId);
      if (!saver) {
        saver = createAutosave(
          Reading.saveProgress,
          () => saveError("阅读进度未能保存，请稍后重试。"),
          300,
        );
        savers.set(bookId, saver);
      }
      saver.schedule({
        bookId,
        cfi: detail.cfi,
        spineIndex: detail.spineIndex ?? 0,
        percent: detail.percent ?? 0,
        chapter: detail.chapter ?? "",
        updatedAt: 0,
      });
    };
    const stop = flushOnLeave(() => {
      for (const saver of savers.values()) void saver.flush();
    });
    window.addEventListener("bookdesk:book-progress", handler);
    return () => {
      window.removeEventListener("bookdesk:book-progress", handler);
      stop();
    };
  }, [saveError]);

  // 启动时恢复上次的模式；空画布、新用户和找不到的书都留在书桌。
  useEffect(() => {
    if (restoredReaderRef.current) return;
    if (!board || !boardState || books.length === 0 || !readerSettingsReady) return;
    restoredReaderRef.current = true;
    void (async () => {
      try {
        const state = await Reading.getState();
        if (state.lastBookId) setLastBookId(state.lastBookId);
        if (state.lastMode !== "reader" || !state.lastBookId) return;
        const bookExists = books.some((b) => b.id === state.lastBookId);
        if (!boardState.stored || !bookExists) {
          void Reading.setLastMode("desk").catch(() => {});
          return;
        }
        await openReader(state.lastBookId);
      } catch {
        /* 状态读不到就留在书桌 */
      }
    })();
  }, [board, boardState, books, readerSettingsReady, openReader]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ bookId?: string | null }>).detail;
      setActiveBookId(typeof detail?.bookId === "string" ? detail.bookId : null);
    };
    window.addEventListener("bookdesk:active-book", handler);
    return () => window.removeEventListener("bookdesk:active-book", handler);
  }, []);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ bookId?: string; cfi?: string | null }>).detail;
      if (!detail?.bookId) return;
      void openReader(detail.bookId, detail.cfi ?? null);
    };
    window.addEventListener("bookdesk:open-reader", handler);
    return () => window.removeEventListener("bookdesk:open-reader", handler);
  }, [openReader]);

  const readerTarget = useCallback(() => {
    return activeBookId ?? lastBookId ?? boardBookIds[0] ?? books[0]?.id ?? null;
  }, [activeBookId, lastBookId, boardBookIds, books]);

  useEffect(() => {
    const stop = events.appReaderMode.on((payload) => {
      if (payload.mode === "reader") {
        if (reader) return;
        const target = readerTarget();
        if (target) void openReader(target);
      } else {
        closeReader();
      }
    });
    return stop;
  }, [reader, readerTarget, openReader, closeReader]);

  // 菜单里写了快捷键；这里再兜一层，网页预览里也能用。
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === "r") {
        if (reader) return;
        event.preventDefault();
        const target = readerTarget();
        if (target) void openReader(target);
      } else if (key === "d") {
        if (!reader) return;
        event.preventDefault();
        closeReader();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [reader, readerTarget, openReader, closeReader]);

  const runImport = useCallback(
    async (paths?: string[]) => {
      try {
        const result = paths
          ? await Library.importPaths(paths)
          : await Library.pickAndImport();
        await refreshBooks();
        for (const err of result.errors) {
          toast(`${fileName(err.path)}：${err.message}`, "error");
        }
        const first = result.books[0];
        if (first) {
          toast(
            result.books.length === 1
              ? `已导入《${first.title}》`
              : `已导入 ${result.books.length} 本书`,
          );
          addBookToBoard({
            id: first.id,
            title: first.title,
            author: first.author,
            coverRelPath: first.coverRelPath,
            collection: first.collection,
          });
        }
      } catch (err) {
        toast(`导入失败：${errorText(err)}`, "error");
      } finally {
        setImporting(null);
      }
    },
    [addBookToBoard, refreshBooks, toast],
  );

  // 从文件夹批量导入：递归找 EPUB，跳过书架里已有的同名同作者同大小的书。
  const importFolder = useCallback(async () => {
    try {
      const result = await Library.pickAndImportFolder();
      if (result.cancelled) return;
      await refreshBooks();
      for (const err of result.errors) {
        toast(`${fileName(err.path)}：${err.message}`, "error");
      }
      if (result.books.length > 0) {
        const skipped = result.skipped > 0 ? `，跳过 ${result.skipped} 本已有` : "";
        toast(`已导入 ${result.books.length} 本书${skipped}，可在书架里查看`);
        return;
      }
      if (result.scanned === 0) {
        toast("这个文件夹里没有 EPUB", "error");
      } else if (result.skipped > 0) {
        toast(`这 ${result.skipped} 本书都已经在书架上了`);
      }
    } catch (err) {
      toast(`导入文件夹失败：${errorText(err)}`, "error");
    } finally {
      setImporting(null);
    }
  }, [refreshBooks, toast]);

  // 导入用户自己的笔记文件：后端只解析和匹配书，卡片由画布负责落位。
  const importNotes = useCallback(async () => {
    try {
      const result = await Notes.pickAndImportNotes();
      for (const err of result.errors) {
        toast(`${fileName(err.path)}：${err.message}`, "error");
      }
      if (result.notes.length > 0) {
        window.dispatchEvent(
          new CustomEvent("bookdesk:add-note-cards", {
            detail: { notes: result.notes, skipped: result.skipped },
          }),
        );
        return;
      }
      if (result.skipped > 0) {
        toast("这些笔记都已经在书桌上了");
      } else if (result.errors.length === 0) {
        toast("没有读到笔记；支持 Markdown、CSV、JSON", "error");
      }
    } catch (err) {
      toast(`导入笔记失败：${errorText(err)}`, "error");
    }
  }, [toast]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | { added?: number; skipped?: number }
        | undefined;
      const added = detail?.added ?? 0;
      const skipped = detail?.skipped ?? 0;
      if (added > 0) {
        toast(`已导入 ${added} 条笔记${skipped > 0 ? `，跳过 ${skipped} 条重复` : ""}`);
      } else if (skipped > 0) {
        toast("这些笔记都已经在书桌上了");
      }
    };
    window.addEventListener("bookdesk:note-cards-added", handler);
    return () => window.removeEventListener("bookdesk:note-cards-added", handler);
  }, [toast]);

  useEffect(() => {
    let stop: (() => void) | undefined;
    try {
      stop = onFileDrop(({ paths }) => {
        const epubs = paths.filter((p) => p.toLowerCase().endsWith(".epub"));
        if (epubs.length === 0) {
          toast("只支持导入 .epub 文件", "error");
          return;
        }
        void runImport(epubs);
      });
    } catch {
      /* 在普通浏览器里预览时没有文件拖放 */
    }
    return () => stop?.();
  }, [runImport, toast]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey) return;
      if (event.key.toLowerCase() !== "f") return;
      event.preventDefault();
      setLibraryOpen(false);
      setAskRequest(null);
      setSearchOpen((v) => !v);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    const stop = appEvent("app:add-book").on(() => {
      void runImport();
    });
    return stop;
  }, [runImport]);

  useEffect(() => {
    const stop = appEvent("app:add-folder").on(() => {
      void importFolder();
    });
    return stop;
  }, [importFolder]);

  // Finder 里双击 .epub（或把文件拖到程序图标上）时，由 Go 侧转成这个事件。
  useEffect(() => {
    const stop = events.appOpenFile.on((payload) => {
      if (payload.path) void runImport([payload.path]);
    });
    return stop;
  }, [runImport]);

  useEffect(() => {
    const onChat = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | { characterId?: string | null; bookId?: string; name?: string; description?: string; sessionKey?: string; isCopy?: boolean }
        | undefined;
      if (!detail?.bookId) return;
      const book = books.find((b) => b.id === detail.bookId);
      setLibraryOpen(false);
      setSearchOpen(false);
      setSettingsOpen(false);
      if (!workspaceRef.current.lab) setAskRequest(null);
      setCompanionKind("chat");
      if (workspaceRef.current.lab && !workspaceRef.current.reader) setLabTab("companion");
      setChatTarget({
        characterId: typeof detail.characterId === "string" ? detail.characterId : null,
        bookId: detail.bookId,
        bookTitle: book?.title ?? "这本书",
        name: detail.name || "这个人物",
        description: detail.description ?? "",
        sessionKey: detail.sessionKey,
        isCopy: detail.isCopy,
      });
    };
    const onAsk = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | { bookId?: string; bookTitle?: string; mode?: string; selection?: string }
        | undefined;
      if (!detail?.bookId || !detail.selection) return;
      const mode =
        detail.mode === "explain" || detail.mode === "translate" ? detail.mode : "ask";
      setLibraryOpen(false);
      setSearchOpen(false);
      setSettingsOpen(false);
      if (!workspaceRef.current.lab) setChatTarget(null);
      setCompanionKind("ask");
      if (workspaceRef.current.lab && !workspaceRef.current.reader) setLabTab("companion");
      setAskRequest({
        bookId: detail.bookId,
        bookTitle: detail.bookTitle || "这本书",
        mode,
        selection: detail.selection,
      });
    };
    const onLookup = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | { word?: string; sentence?: string; bookTitle?: string }
        | undefined;
      if (!detail?.word) return;
      setLookup({
        word: detail.word,
        sentence: detail.sentence ?? "",
        bookTitle: detail.bookTitle ?? "",
      });
    };
    const onShare = (event: Event) => {
      const detail = (event as CustomEvent<ShareCardRequest>).detail;
      if (!detail?.quote?.trim()) return;
      const book = books.find((item) => item.id === detail.bookId);
      setShareRequest({
        ...detail,
        bookTitle: book?.title || detail.bookTitle || "未命名书籍",
        author: book?.author ?? detail.author ?? null,
        color: detail.color || "yellow",
      });
    };
    const onExport = (event: Event) => {
      const detail = (event as CustomEvent<{ bookId?: string }>).detail;
      if (!detail?.bookId) return;
      setExportBookId(detail.bookId);
    };
    window.addEventListener("bookdesk:open-chat", onChat);
    window.addEventListener("bookdesk:ask-selection", onAsk);
    window.addEventListener("bookdesk:lookup-word", onLookup);
    window.addEventListener(SHARE_CARD_EVENT, onShare);
    window.addEventListener(EXPORT_BOOK_EVENT, onExport);
    return () => {
      window.removeEventListener("bookdesk:open-chat", onChat);
      window.removeEventListener("bookdesk:ask-selection", onAsk);
      window.removeEventListener("bookdesk:lookup-word", onLookup);
      window.removeEventListener(SHARE_CARD_EVENT, onShare);
      window.removeEventListener(EXPORT_BOOK_EVENT, onExport);
    };
  }, [books]);

  // 全屏阅读里看不到画布，生成摘录卡后回一句，免得以为没生效。
  useEffect(() => {
    const handler = () => {
      if (reader) toast("已放到书桌");
    };
    window.addEventListener("bookdesk:quote-card-added", handler);
    return () => window.removeEventListener("bookdesk:quote-card-added", handler);
  }, [reader, toast]);

  const addTextCard = useCallback(() => {
    window.dispatchEvent(new CustomEvent("bookdesk:add-text-card"));
  }, []);

  const addImageCard = useCallback(async () => {
    const boardId = workspaceRef.current.boardId;
    const copyId = workspaceRef.current.lab?.boardId;
    try {
      const relPath = await Library.pickImage();
      if (!relPath) return;
      if (workspaceRef.current.boardId !== boardId || workspaceRef.current.lab?.boardId !== copyId) {
        toast("画布已切换，请在目标画布重新选择图片。"); return;
      }
      window.dispatchEvent(
        new CustomEvent("bookdesk:add-image-card", { detail: { relPath, boardId } }),
      );
    } catch (err) {
      toast(`选择图片失败：${errorText(err)}`, "error");
    }
  }, [toast]);

  return (
    <div ref={appRef} className={`app ${lab ? "is-lab" : ""}`}
      style={{ "--workspace-panel-width": `${layout.panelWidth}px` } as CSSProperties}>
      {reader ? null : (
        <TopBar
          boards={boards}
          activeBoardId={board?.id ?? ""}
          boardName={board?.name ?? "我的画布"}
          highlightCount={highlightCount}
          searchOpen={searchOpen}
          settingsOpen={settingsOpen}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onAddBook={() => void runImport()}
          onOpenBoards={() => void refreshBoards()}
          onSwitchBoard={(id) => void switchBoard(id)}
          onCreateBoard={() => void createBoard()}
          onRenameBoard={(id, name) => void renameBoard(id, name)}
          onDeleteBoard={(id) => void deleteBoard(id)}
          workspace={ExperimentalCanvas ? {
            ...labChrome, active: !!lab,
            onEnter: () => void enterCanvasLab(), onExit: () => void leaveCanvasLab(),
            onRetry: () => void labController.current?.retry(), onPage: (id) => labController.current?.switchPage(id),
          } : undefined}
          onOpenLibrary={() => {
            setSearchOpen(false);
            setSettingsOpen(false);
            setChatTarget(null);
            setAskRequest(null);
            setLibraryOpen((v) => !v);
          }}
          onOpenExcerpts={toggleExcerpts}
          onImportNotes={() => void importNotes()}
          onOpenSearch={toggleSearch}
          onOpenReader={() => {
            const target = readerTarget();
            if (target) void openReader(target);
          }}
          canRead={books.length > 0}
          onOpenSettings={() => {
            setLibraryOpen(false);
            setSearchOpen(false);
            setChatTarget(null);
            setAskRequest(null);
            setSettingsOpen((v) => !v);
          }}
        />
      )}
      <div className={`app-body ${sidebarOpen ? "has-sidebar" : ""}`}>
        {lab ? null : <Toolbar
          tool={tool}
          onSelect={setTool}
          onAddTextCard={addTextCard}
          onAddImageCard={() => void addImageCard()}
          onAddBook={() => void runImport()}
          onOpenLibrary={() => {
            setSearchOpen(false);
            setSettingsOpen(false);
            setChatTarget(null);
            setAskRequest(null);
            setLibraryOpen((v) => !v);
          }}
          onFitView={() => window.dispatchEvent(new CustomEvent("bookdesk:fit-view"))}
          onCreateBoard={() => void createBoard()}
          onGenerateImage={showImageGenerator}
          onOpenCanvasLab={ExperimentalCanvas ? () => void enterCanvasLab() : undefined}
        />}
        {sidebarOpen ? (
          <Sidebar
            books={books}
            boards={boards}
            activeBoardId={board?.id ?? ""}
            onRead={(book) => void openReader(book.id)}
            onAddToBoard={addBookToBoard}
            onSwitchBoard={(id) => void switchBoard(id)}
            onCreateBoard={() => void createBoard()}
            onSetCollection={setBookCollection}
            onSetFolder={setBoardFolder}
            onImport={() => void runImport()}
          />
        ) : null}
        {board && lab && lab.boardId === board.id && ExperimentalCanvas ? (
          <Suspense fallback={<div className="canvas-wrap canvas-loading">正在加载白板实验…</div>}>
            <ExperimentalCanvas
              key={board.id}
              board={board}
              source={lab.source}
              controllerRef={labController}
              onExit={() => void leaveCanvasLab()}
              onOpenLibrary={() => setLibraryOpen(true)}
              onAddImage={() => void addImageCard()}
              onSaveError={saveError}
              fullscreenOpen={!!reader}
              books={books}
              onChromeChange={setLabChrome}
              panelTab={labTab}
              onPanelTabChange={setLabTab}
              panelWidth={layout.panelWidth}
              maxPanelWidth={layout.maxPanelWidth}
              onPanelWidthChange={setRequestedPanelWidth}
              companionAvailable={!!askRequest || !!chatTarget || imageGenOpen}
              onGenerateImage={showImageGenerator}
            />
          </Suspense>
        ) : board && boardState ? (
          <CanvasBoard
            key={board.id}
            controllerRef={boardController}
            tool={tool}
            board={board}
            initialNodes={boardState.nodes}
            initialEdges={boardState.edges}
            initialViewport={boardState.viewport}
            hasStoredViewport={boardState.stored}
            hasBooks={books.length > 0}
            onAddBook={() => void runImport()}
            onOpenLibrary={() => {
              setSearchOpen(false);
              setLibraryOpen(true);
            }}
            onSaveError={saveError}
          />
        ) : (
          <div className="canvas-wrap canvas-loading">正在打开画布…</div>
        )}
        {reader ? (
          <ReaderView
            key={`${reader.book.id}:${reader.initialCfi ?? "start"}`}
            book={reader.book}
            settings={readerSettings}
            initialCfi={reader.initialCfi}
            initialSpineIndex={reader.initialSpineIndex}
            initialPercent={reader.initialPercent}
            initialReveal={reader.initialReveal}
            onSettingsChange={updateReaderSettings}
            onClose={closeReader}
            onProgress={handleReaderProgress}
            onOpenExcerpts={toggleExcerpts}
            onOpenSearch={toggleSearch}
          />
        ) : null}
        <LibraryDrawer
          open={libraryOpen}
          books={books}
          onClose={() => setLibraryOpen(false)}
          onAdd={(book) => {
            addBookToBoard(book);
            setLibraryOpen(false);
          }}
          onRead={(book) => {
            setLibraryOpen(false);
            void openReader(book.id);
          }}
          onImport={() => void runImport()}
          onImportFolder={() => void importFolder()}
        />
        <ExcerptsPanel
          open={excerptsOpen}
          books={books}
          onClose={() => setExcerptsOpen(false)}
          onOpenHighlight={openHighlight}
        />
        <SearchPanel
          open={searchOpen}
          books={books}
          onClose={() => setSearchOpen(false)}
          onOpenHit={openSearchHit}
        />
        <div className={`workspace-companions ${dockedCompanions ? "is-docked" : ""} ${labTab === "companion" ? "is-visible" : ""}`}
          onPointerDownCapture={() => { if (dockedCompanions) window.dispatchEvent(new Event("bookdesk:lab-blur")); }}
          onKeyDown={(event) => {
            if (!dockedCompanions) return;
            event.stopPropagation();
            if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); setLabTab(null); }
          }}
          aria-hidden={dockedCompanions && labTab !== "companion"} inert={dockedCompanions && labTab !== "companion"}>
          <nav className="workspace-companion-tabs" aria-label="伴读任务">
            {chatTarget ? <button aria-pressed={companionKind === "chat"} onClick={() => setCompanionKind("chat")}>人物对话</button> : null}
            {askRequest ? <button aria-pressed={companionKind === "ask"} onClick={() => setCompanionKind("ask")}>选区问答</button> : null}
            <button aria-pressed={companionKind === "image"} onClick={() => { setImageGenOpen(true); setCompanionKind("image"); }}>生成图片</button>
          </nav>
          <div className="workspace-companion-slot" aria-hidden={companionKind !== "chat"} inert={companionKind !== "chat"}>
            <ChatPanel target={chatTarget} onClose={() => dismissCompanion("chat")} />
          </div>
          <div className="workspace-companion-slot" aria-hidden={companionKind !== "ask"} inert={companionKind !== "ask"}>
            <AskPanel request={askRequest} onClose={() => dismissCompanion("ask")} />
          </div>
          <div className="workspace-companion-slot" aria-hidden={companionKind !== "image"} inert={companionKind !== "image"}>
            <ImageGenPanel open={imageGenOpen} boardId={board?.id}
              workspaceKey={`${lab ? "lab" : "original"}:${board?.id ?? ""}`} onClose={() => dismissCompanion("image")} />
          </div>
        </div>
        <SettingsPanel open={settingsOpen} onClose={() => setSettingsOpen(false)} />
        <LookupPanel request={lookup} onClose={() => setLookup(null)} />
      </div>

      {importing ? (
        <div className="import-progress">
          <span className="import-progress-label">
            正在导入 {importing.title}
            {importing.total > 1 ? `（${importing.done}/${importing.total}）` : ""}
          </span>
          <div className="progress-track">
            <div
              className="progress-fill"
              style={{
                width: `${importing.total > 0 ? Math.round((importing.done / importing.total) * 100) : 0}%`,
              }}
            />
          </div>
        </div>
      ) : null}

      <ShareCardDialog
        request={shareRequest}
        onClose={() => setShareRequest(null)}
        onDone={(message) => toast(message)}
        onError={(message) => toast(message, "error")}
      />
      <BookExportDialog
        bookId={exportBookId}
        onClose={() => setExportBookId(null)}
        onDone={(message) => toast(message)}
        onError={(message) => toast(message, "error")}
      />

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind === "error" ? "is-error" : ""}`}>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
