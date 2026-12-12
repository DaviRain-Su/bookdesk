import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { event as appEvent, onFileDrop } from "mygo-runtime";
import type { Edge, Node, Viewport } from "@xyflow/react";
import TopBar, { type BoardOption, type WorkspaceView } from "./components/TopBar";
import ErrorBoundary from "./components/ErrorBoundary";
import Toolbar, { type Tool } from "./components/Toolbar";
import CanvasBoard, { markBoardDeleted, restoreBoardSaving } from "./components/CanvasBoard";
import type { LibraryBook } from "./lib/library";
import type { ChatTarget } from "./components/ChatPanel";
import type { AskRequest } from "./components/AskPanel";
import type { DiagramPreviewRequest } from "./components/diagram/DiagramLightbox";
import type { LookupRequest } from "./components/LookupPanel";
import type { ReaderBook } from "./components/reader/ReaderView";
import type { ReaderProgress } from "./components/reader/useEpubReader";
import { DEFAULT_READER_SETTINGS } from "./components/reader/settings";
import type { SearchHit } from "./lib/search";
import type { BookLocation, Highlight } from "./types";
import { Board, Library, Notes, Reading, events, type BookProgress, type ReadingSettings } from "./mygo";
import { parseEdges, parseNodes, parseViewport } from "./lib/board";
import { emitBookdesk, onBookdesk } from "./lib/events";
import { errorText, fileName } from "./lib/format";
import { applyUiTheme, loadUiTheme, saveUiTheme, type UiTheme } from "./lib/uiTheme";
import type { RevealTarget } from "./lib/reveal";
import type { ShareCardRequest } from "./lib/share";
import { createAutosave, flushOnLeave } from "./lib/autosave";

type Toast = { id: string; message: string; kind: "info" | "error" };
const ReaderView = lazy(() => import("./components/reader/ReaderView"));
const ShareCardDialog = lazy(() => import("./components/ShareCardDialog"));
const BookExportDialog = lazy(() => import("./components/BookExportDialog"));
const BookEditDialog = lazy(() => import("./components/BookEditDialog"));
const LibraryView = lazy(() => import("./components/LibraryView"));
const BookPickerModal = lazy(() => import("./components/BookPickerModal"));
const ExcerptsPanel = lazy(() => import("./components/ExcerptsPanel"));
const SearchPanel = lazy(() => import("./components/SearchPanel"));
const ChatPanel = lazy(() => import("./components/ChatPanel"));
const AskPanel = lazy(() => import("./components/AskPanel"));
const SettingsPanel = lazy(() => import("./components/SettingsPanel"));
const ImageGenPanel = lazy(() => import("./components/ImageGenPanel"));
const DiagramGenPanel = lazy(() => import("./components/DiagramGenPanel"));
const DiagramLightbox = lazy(() => import("./components/diagram/DiagramLightbox"));
const LookupPanel = lazy(() => import("./components/LookupPanel"));

/** 记录抽屉/弹窗是否曾打开，首次打开前不挂载并保留关闭过渡与在途状态。 */
function useEverOpened(open: boolean): boolean {
  const [everOpened, setEverOpened] = useState(open);
  useEffect(() => {
    if (open) setEverOpened(true);
  }, [open]);
  return everOpened || open;
}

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

function syncBookCard(bookId: string, cfi: string) {
  // 等全屏阅读卸载或替换后再通知书卡，避免两个引擎同时跳转。
  window.setTimeout(() => {
    emitBookdesk("bookdesk:sync-position", { bookId, cfi });
  }, 0);
}

export default function App() {
  const [tool, setTool] = useState<Tool>("select");
  const [uiTheme, setUiTheme] = useState<UiTheme>(() => loadUiTheme());
  const [books, setBooks] = useState<LibraryBook[]>([]);
  const booksRef = useRef<LibraryBook[]>(books);
  booksRef.current = books;
  const [board, setBoard] = useState<{ id: string; name: string } | null>(null);
  const [boardLoadError, setBoardLoadError] = useState<string | null>(null);
  const [boardRetrySeq, setBoardRetrySeq] = useState(0);
  const [boards, setBoards] = useState<BoardOption[]>([]);
  const [boardState, setBoardState] = useState<BoardState | null>(null);
  const activeBoardIdRef = useRef<string | undefined>(undefined);
  activeBoardIdRef.current = board?.id;
  const boardLoadRequest = useRef(0);
  const latestReading = useRef(new Map<string, { cfi: string; spineIndex?: number; percent?: number }>());
  const pendingCardSync = useRef(new Map<string, { cfi: string; spineIndex?: number; percent?: number }>());
  const [activeView, setActiveView] = useState<WorkspaceView>("desk");
  const activeViewRef = useRef<WorkspaceView>(activeView);
  activeViewRef.current = activeView;
  const [bookPickerOpen, setBookPickerOpen] = useState(false);
  const [progressByBook, setProgressByBook] = useState<Record<string, BookProgress>>({});
  const [highlightCounts, setHighlightCounts] = useState<Record<string, number>>({});
  const [excerptsOpen, setExcerptsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [imageGenOpen, setImageGenOpen] = useState(false);
  const [diagramGenOpen, setDiagramGenOpen] = useState(false);
  const [chatTarget, setChatTarget] = useState<ChatTarget | null>(null);
  // 对话中心抽屉整体开合：target 为空时显示会话列表，也允许打开。
  const [chatOpen, setChatOpen] = useState(false);
  const [askRequest, setAskRequest] = useState<AskRequest | null>(null);
  const [lookup, setLookup] = useState<LookupRequest | null>(null);
  const [shareRequest, setShareRequest] = useState<ShareCardRequest | null>(null);
  const [exportBookId, setExportBookId] = useState<string | null>(null);
  const [editingBook, setEditingBook] = useState<LibraryBook | null>(null);
  const [diagramPreview, setDiagramPreview] = useState<DiagramPreviewRequest | null>(null);
  const libraryMounted = useEverOpened(activeView === "library");
  const bookPickerMounted = useEverOpened(bookPickerOpen);
  const excerptsMounted = useEverOpened(excerptsOpen);
  const searchMounted = useEverOpened(searchOpen);
  const chatDrawerOpen = chatOpen || chatTarget !== null;
  const chatMounted = useEverOpened(chatDrawerOpen);
  const askMounted = useEverOpened(askRequest !== null);
  const imageGenMounted = useEverOpened(imageGenOpen);
  const diagramGenMounted = useEverOpened(diagramGenOpen);
  const settingsMounted = useEverOpened(settingsOpen);
  const lookupMounted = useEverOpened(lookup !== null);
  const diagramPreviewMounted = useEverOpened(diagramPreview !== null);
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
  const closeOverlays = useCallback(
    (opts?: {
      keep?: "picker" | "search" | "excerpts" | "settings" | "chat" | "ask" | "imageGen";
      closeDiagramGen?: boolean;
    }) => {
      const keep = opts?.keep;
      if (keep !== "picker") setBookPickerOpen(false);
      if (keep !== "search") setSearchOpen(false);
      if (keep !== "excerpts") setExcerptsOpen(false);
      if (keep !== "settings") setSettingsOpen(false);
      if (keep !== "chat") {
        setChatOpen(false);
        setChatTarget(null);
      }
      if (keep !== "ask") setAskRequest(null);
      if (keep !== "imageGen") setImageGenOpen(false);
      if (opts?.closeDiagramGen) setDiagramGenOpen(false);
    },
    [],
  );
  const showImageGenerator = useCallback(() => {
    closeOverlays({ keep: "imageGen", closeDiagramGen: true });
    setImageGenOpen(true);
  }, [closeOverlays]);
  const toggleDiagramGenerator = useCallback(() => {
    closeOverlays();
    setDiagramGenOpen((v) => !v);
  }, [closeOverlays]);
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
  const toastTimers = useRef(new Set<number>());

  const toast = useCallback((message: string, kind: Toast["kind"] = "info") => {
    const id = crypto.randomUUID();
    setToasts((list) => [...list, { id, message, kind }]);
    const timer = window.setTimeout(
      () => {
        toastTimers.current.delete(timer);
        setToasts((list) => list.filter((t) => t.id !== id));
      },
      kind === "error" ? 6500 : 3200,
    );
    toastTimers.current.add(timer);
  }, []);

  const saveError = useCallback((message: string) => toast(message, "error"), [toast]);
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

  useEffect(() => {
    applyUiTheme(uiTheme);
    saveUiTheme(uiTheme);
  }, [uiTheme]);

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
          importedAt: b.importedAt,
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
      const counts: Record<string, number> = {};
      for (const item of list) {
        counts[item.bookId] = (counts[item.bookId] ?? 0) + 1;
      }
      setHighlightCounts(counts);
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

  useEffect(() => {
    if (activeView !== "library" && !bookPickerOpen) return;
    let cancelled = false;
    void Promise.resolve()
      .then(() => Reading.listProgress())
      .then((list) => {
        if (cancelled || !Array.isArray(list)) return;
        const next: Record<string, BookProgress> = {};
        for (const p of list) next[p.bookId] = p;
        setProgressByBook(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeView, bookPickerOpen, books]);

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

  const toggleUiTheme = useCallback(() => {
    setUiTheme((prev) => {
      const next: UiTheme = prev === "dark" ? "light" : "dark";
      if (next === "dark" && readerSettingsRef.current.theme !== "night") {
        updateReaderSettings({ theme: "night" });
      } else if (next === "light" && readerSettingsRef.current.theme === "night") {
        updateReaderSettings({ theme: "paper" });
      }
      return next;
    });
  }, [updateReaderSettings]);

  useEffect(() => {
    const offChanged = onBookdesk("bookdesk:highlights-changed", () => void refreshHighlights());
    const offBooks = onBookdesk("bookdesk:board-books", (detail) => {
      const ids = detail?.bookIds;
      if (!Array.isArray(ids)) return;
      setBoardBookIds((prev) =>
        prev.length === ids.length && prev.every((v, i) => v === ids[i]) ? prev : ids,
      );
    });
    return () => {
      offChanged();
      offBooks();
    };
  }, [refreshHighlights]);

  const refreshBoards = useCallback(async () => {
    try {
      const list = await Board.list();
      setBoards(
        list.map((b) => ({
          id: b.id,
          name: b.name,
          folder: b.folder,
          bookIds: b.bookIds ?? [],
        })),
      );
    } catch {
      /* 列表刷新失败不影响当前画布 */
    }
  }, []);

  const openBoard = useCallback(async (id: string) => {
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
    setBoardLoadError(null);
    (async () => {
      try {
        const summaries = await Board.list();
        const target = summaries[0] ?? (await Board.create("我的画布"));
        if (cancelled) return;
        setBoards(
          summaries.length > 0
            ? summaries.map((b) => ({
                id: b.id,
                name: b.name,
                folder: b.folder,
                bookIds: b.bookIds ?? [],
              }))
            : [{ id: target.id, name: target.name, folder: null, bookIds: [] }],
        );
        const ok = await openBoard(target.id);
        if (!ok && !cancelled) throw new Error("画布不存在");
      } catch (err) {
        if (cancelled) return;
        const message = errorText(err);
        toast(`无法打开画布：${message}`, "error");
        setBoardLoadError(message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [openBoard, toast, boardRetrySeq]);

  const switchBoard = useCallback(
    async (id: string) => {
      if (board?.id === id) return;
      try {
        const ok = await openBoard(id);
        if (!ok) throw new Error("画布不存在");
        setChatOpen(false);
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
      setChatOpen(false);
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
          setChatOpen(false);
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
    let hideTimer = 0;
    const stop = events.libraryImportProgress.on((payload) => {
      if (hideTimer) {
        window.clearTimeout(hideTimer);
        hideTimer = 0;
      }
      setImporting(payload);
      if (payload.total > 0 && payload.done >= payload.total) {
        hideTimer = window.setTimeout(() => {
          hideTimer = 0;
          setImporting(null);
        }, 900);
      }
    });
    return () => {
      stop();
      if (hideTimer) window.clearTimeout(hideTimer);
    };
  }, []);

  useEffect(() => {
    if (activeView === "library") {
      void refreshBoards();
    }
  }, [activeView, refreshBoards]);

  const addBookToBoard = useCallback((book: LibraryBook) => {
    setActiveView("desk");
    window.setTimeout(() => {
      emitBookdesk("bookdesk:add-book", {
        bookId: book.id,
        title: book.title,
        author: book.author,
      });
    }, 0);
  }, []);

  const jumpToBookOnBoard = useCallback(
    async (boardId: string, book: LibraryBook) => {
      if (boardId !== board?.id) {
        await switchBoard(boardId);
      }
      setActiveView("desk");
      window.setTimeout(() => {
        emitBookdesk("bookdesk:add-book", {
          bookId: book.id,
          title: book.title,
          author: book.author,
        });
      }, 40);
    },
    [board?.id, switchBoard],
  );

  const addManyBooksToBoard = useCallback(
    (targets: LibraryBook[]) => {
      if (targets.length === 0) return;
      setActiveView("desk");
      window.setTimeout(() => {
        for (const book of targets) {
          emitBookdesk("bookdesk:add-book", {
            bookId: book.id,
            title: book.title,
            author: book.author,
          });
        }
      }, 0);
      toast(`已将 ${targets.length} 本书放到当前画布`);
    },
    [toast],
  );

  const setBookCollection = useCallback(
    (bookId: string, collection: string) => {
      void Library.setCollection(bookId, collection)
        .then(() => refreshBooks())
        .catch((err) => toast(`移动失败：${errorText(err)}`, "error"));
    },
    [refreshBooks, toast],
  );

  const setManyBookCollection = useCallback(
    (bookIds: string[], collection: string) => {
      if (bookIds.length === 0) return;
      void Promise.all(bookIds.map((id) => Library.setCollection(id, collection)))
        .then(() => refreshBooks())
        .then(() => {
          toast(
            collection
              ? `已将 ${bookIds.length} 本书移入「${collection}」`
              : `已将 ${bookIds.length} 本书移出合集`,
          );
        })
        .catch((err) => toast(`批量移动失败：${errorText(err)}`, "error"));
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
      const book = booksRef.current.find((b) => b.id === bookId);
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
        closeOverlays({ keep: "chat" });
        // 伴读面板跟着书走：换一本书时关掉上一本的对话和问答，同一本书则保留。
        setChatOpen(false);
        setChatTarget((current) => (current && current.bookId !== bookId ? null : current));
        setAskRequest((current) =>
          current && current.bookId !== bookId ? null : current,
        );
        if (document.scrollingElement) {
          document.scrollingElement.scrollLeft = 0;
          document.scrollingElement.scrollTop = 0;
        }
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
    [],
  );

  // 把「打开某本书并跳到某个位置」收成一条路：搜索结果、摘录、
  // 卡片上的「回到书里」都走这里，免得三处各写一份。
  const revealInBook = useCallback(
    (bookId: string, title: string, author: string | null, reveal: RevealTarget) => {
      if (reader) {
        if (reader.book.id === bookId) {
          emitBookdesk("bookdesk:reveal-location", reveal);
        } else {
          void openReader(bookId, reveal.cfi ?? null, reveal);
        }
        return;
      }
      if (boardBookIds.includes(bookId)) {
        setActiveView("desk");
        window.setTimeout(() => {
          emitBookdesk("bookdesk:reveal-location", reveal);
        }, 0);
        return;
      }
      setActiveView("desk");
      window.setTimeout(() => {
        emitBookdesk("bookdesk:add-book", { bookId, title, author, reveal });
      }, 0);
    },
    [boardBookIds, openReader, reader],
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
      const book = booksRef.current.find((b) => b.id === hit.bookId);
      revealInBook(hit.bookId, hit.title, book?.author ?? null, reveal);
    },
    [revealInBook],
  );

  const handleBookUpdated = useCallback((updated: LibraryBook) => {
    setBooks((list) => list.map((b) => (b.id === updated.id ? updated : b)));
    setEditingBook((cur) => (cur && cur.id === updated.id ? updated : cur));
    setReader((cur) =>
      cur && cur.book.id === updated.id
        ? { ...cur, book: { id: updated.id, title: updated.title, author: updated.author } }
        : cur,
    );
    emitBookdesk("bookdesk:book-updated", {
      bookId: updated.id,
      title: updated.title,
      author: updated.author,
    });
  }, []);

  const allCollections = useMemo(() => {
    const names = new Set<string>();
    for (const book of books) {
      const col = (book.collection ?? "").trim();
      if (col) names.add(col);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  }, [books]);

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
      const book = booksRef.current.find((b) => b.id === highlight.bookId);
      revealInBook(highlight.bookId, book?.title ?? "这本书", book?.author ?? null, reveal);
    },
    [revealInBook],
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
      const book = booksRef.current.find((b) => b.id === bookId);
      revealInBook(bookId, book?.title ?? "这本书", book?.author ?? null, reveal);
    },
    [revealInBook],
  );

  useEffect(() => {
    return onBookdesk("bookdesk:open-quote-location", (detail) => {
      if (!detail?.bookId || !detail.location) return;
      openBookLocation(detail.bookId, detail.quote ?? "", detail.location);
    });
  }, [openBookLocation]);

  const toggleExcerpts = useCallback(() => {
    closeOverlays({ keep: "excerpts" });
    setExcerptsOpen((v) => !v);
  }, [closeOverlays]);

  const toggleSearch = useCallback(() => {
    closeOverlays({ keep: "search" });
    setSearchOpen((v) => !v);
  }, [closeOverlays]);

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

  const sendExcerptToBoard = useCallback(
    (highlight: Highlight, bookTitle: string) => {
      const source = highlight.location.pageLabel
        ? `${bookTitle} · ${highlight.location.pageLabel}`
        : bookTitle;
      setExcerptsOpen(false);
      if (reader) closeReader();
      setActiveView("desk");
      window.setTimeout(() => {
        emitBookdesk("bookdesk:add-quote-card", {
          bookId: highlight.bookId,
          bookTitle,
          quote: highlight.text,
          source,
          location: highlight.location,
          body: highlight.comment ?? undefined,
        });
      }, 0);
      toast("摘录卡已放到当前画布");
    },
    [closeReader, reader, toast],
  );

  const handleReaderProgress = useCallback((progress: ReaderProgress) => {
    readerProgressRef.current = progress;
    emitBookdesk("bookdesk:book-progress", progress);
  }, []);

  // handleDeleteBook 从书架删除一本书：正文索引、划线、进度一起清掉。
  // 正在读的书被删除时关掉阅读器，避免挂在已删除的数据上。
  const handleDeleteBook = useCallback(
    async (book: LibraryBook) => {
      const ok = window.confirm(
        `从书架删除《${book.title}》？\n\n正文索引、这本书里的划线和阅读进度都会一并删除；引用它的摘录卡片会保留。此操作不可撤销。`,
      );
      if (!ok) return;
      try {
        await Library.deleteBook(book.id);
        setReader((current) => (current?.book.id === book.id ? null : current));
        await refreshBooks();
        await refreshHighlights();
        toast(`已删除《${book.title}》`, "info");
      } catch (err) {
        toast(`删除失败：${errorText(err)}`, "error");
      }
    },
    [refreshBooks, refreshHighlights, toast],
  );

  const handleDeleteManyBooks = useCallback(
    async (targets: LibraryBook[]) => {
      if (targets.length === 0) return;
      const ok = window.confirm(
        `从书架删除所选的 ${targets.length} 本书？\n\n正文索引、这些书里的划线和阅读进度都会一并删除；引用它们的摘录卡片会保留。此操作不可撤销。`,
      );
      if (!ok) return;
      const deletedIds = new Set<string>();
      let failed = 0;
      for (const book of targets) {
        try {
          await Library.deleteBook(book.id);
          deletedIds.add(book.id);
        } catch {
          failed += 1;
        }
      }
      if (deletedIds.size > 0) {
        setReader((current) =>
          current && deletedIds.has(current.book.id) ? null : current,
        );
        await refreshBooks();
        await refreshHighlights();
      }
      if (failed > 0) {
        toast(`已删除 ${deletedIds.size} 本，${failed} 本删除失败`, "error");
      } else {
        toast(`已删除 ${deletedIds.size} 本书`, "info");
      }
    },
    [refreshBooks, refreshHighlights, toast],
  );

  // 书卡和全屏阅读翻页时都往这里报进度；写库前稍微合并一下。
  useEffect(() => {
    const savers = new Map<string, ReturnType<typeof createAutosave<Parameters<typeof Reading.saveProgress>[0]>>>();
    const offProgress = onBookdesk("bookdesk:book-progress", (detail) => {
      if (!detail?.bookId || !detail.cfi) return;
      const bookId = detail.bookId;
      const pending = pendingCardSync.current.get(bookId);
      // 同步全屏位置产生的书卡事件不是用户的新阅读位置；主动翻页才重新接管。
      if (pending && detail.nodeId && detail.fromCardSync) return;
      if (pending) pendingCardSync.current.delete(bookId);
      latestReading.current.set(bookId, { cfi: detail.cfi, spineIndex: detail.spineIndex, percent: detail.percent });
      setProgressByBook((prev) => ({
        ...prev,
        [bookId]: {
          bookId,
          cfi: detail.cfi,
          spineIndex: detail.spineIndex ?? 0,
          percent: detail.percent ?? 0,
          chapter: detail.chapter ?? prev[bookId]?.chapter ?? "",
          updatedAt: Date.now(),
        },
      }));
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
    });
    const stop = flushOnLeave(() => {
      for (const saver of savers.values()) void saver.flush();
    });
    return () => {
      offProgress();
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
    return onBookdesk("bookdesk:active-book", (detail) => {
      setActiveBookId(typeof detail?.bookId === "string" ? detail.bookId : null);
    });
  }, []);

  useEffect(() => {
    return onBookdesk("bookdesk:open-reader", (detail) => {
      if (!detail?.bookId) return;
      void openReader(detail.bookId, detail.cfi ?? null);
    });
  }, [openReader]);

  const readerTarget = useCallback(() => {
    return activeBookId ?? lastBookId ?? boardBookIds[0] ?? booksRef.current[0]?.id ?? null;
  }, [activeBookId, lastBookId, boardBookIds]);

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
          if (activeViewRef.current === "desk") {
            addBookToBoard({
              id: first.id,
              title: first.title,
              author: first.author,
              coverRelPath: first.coverRelPath,
              collection: first.collection,
            });
          }
        }
      } catch (err) {
        toast(`导入失败：${errorText(err)}`, "error");
      } finally {
        setImporting(null);
      }
    },
    [addBookToBoard, refreshBooks, toast],
  );

  // 从文件夹批量导入：递归找 EPUB/MOBI/AZW3，跳过书架里已有的同名同作者同大小的书。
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
        toast("这个文件夹里没有电子书", "error");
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
        emitBookdesk("bookdesk:add-note-cards", {
          notes: result.notes,
          skipped: result.skipped,
        });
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
    return onBookdesk("bookdesk:note-cards-added", (detail) => {
      const added = detail?.added ?? 0;
      const skipped = detail?.skipped ?? 0;
      if (added > 0) {
        toast(`已导入 ${added} 条笔记${skipped > 0 ? `，跳过 ${skipped} 条重复` : ""}`);
      } else if (skipped > 0) {
        toast("这些笔记都已经在书桌上了");
      }
    });
  }, [toast]);

  useEffect(() => {
    let stop: (() => void) | undefined;
    try {
      stop = onFileDrop(({ paths }) => {
        const books = paths.filter((p) =>
          /\.(epub|mobi|azw3|prc|azw)$/i.test(p.toLowerCase()),
        );
        if (books.length === 0) {
          toast("只支持导入 EPUB、MOBI、AZW3 文件", "error");
          return;
        }
        void runImport(books);
      });
    } catch {
      /* 在普通浏览器里预览时没有文件拖放 */
    }
    return () => stop?.();
  }, [runImport, toast]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (event.shiftKey && key === "f") {
        event.preventDefault();
        closeOverlays({ keep: "search" });
        setSearchOpen((v) => !v);
        return;
      }
      if (!event.shiftKey && key === "k") {
        event.preventDefault();
        closeOverlays({ keep: "picker" });
        setBookPickerOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [closeOverlays]);

  // 按 Escape 优先关闭盖在最上面的选书器、查词浮层或抽屉，避免直接退出全屏阅读。
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (bookPickerOpen) {
        event.preventDefault();
        setBookPickerOpen(false);
        return;
      }
      if (lookup) {
        event.preventDefault();
        setLookup(null);
        return;
      }
      if (settingsOpen) {
        event.preventDefault();
        setSettingsOpen(false);
        return;
      }
      if (chatTarget || chatOpen) {
        event.preventDefault();
        setChatOpen(false);
        setChatTarget(null);
        return;
      }
      if (askRequest) {
        event.preventDefault();
        setAskRequest(null);
        return;
      }
      if (imageGenOpen) {
        event.preventDefault();
        setImageGenOpen(false);
        return;
      }
      if (diagramGenOpen) {
        event.preventDefault();
        setDiagramGenOpen(false);
        return;
      }
      if (searchOpen) {
        event.preventDefault();
        setSearchOpen(false);
        return;
      }
      if (excerptsOpen) {
        event.preventDefault();
        setExcerptsOpen(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    bookPickerOpen,
    lookup,
    settingsOpen,
    chatTarget,
    chatOpen,
    askRequest,
    imageGenOpen,
    diagramGenOpen,
    searchOpen,
    excerptsOpen,
  ]);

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

  // Finder 里双击电子书文件（或把文件拖到程序图标上）时，由 Go 侧转成这个事件；
  // 监听挂好后立刻拉取冷启动期间暂存的文件队列，避免丢失。
  useEffect(() => {
    const stop = events.appOpenFile.on((payload) => {
      if (payload.path) void runImport([payload.path]);
    });
    void Library.takePendingOpenFiles()
      .then((paths) => {
        if (paths.length > 0) void runImport(paths);
      })
      .catch(() => {});
    return stop;
  }, [runImport]);

  // 对话中心：进入一段具体对话（关其它抽屉），或只打开会话列表。
  const openChatTarget = useCallback((target: ChatTarget) => {
    closeOverlays({ keep: "chat" });
    setChatTarget(target);
    setChatOpen(true);
  }, [closeOverlays]);

  // 从对话中心点开一段划线问答：对话抽屉让位给问 AI 面板。
  const openAskRequest = useCallback((request: AskRequest) => {
    closeOverlays({ keep: "ask" });
    setAskRequest(request);
  }, [closeOverlays]);

  const openChatCenter = useCallback(() => {
    closeOverlays({ keep: "chat" });
    setChatTarget(null);
    setChatOpen(true);
  }, [closeOverlays]);

  useEffect(() => {
    const offChat = onBookdesk("bookdesk:open-chat", (detail) => {
      if (!detail?.bookId) return;
      const book = booksRef.current.find((b) => b.id === detail.bookId);
      openChatTarget({
        characterId: typeof detail.characterId === "string" ? detail.characterId : null,
        bookId: detail.bookId,
        bookTitle: book?.title ?? detail.bookTitle ?? "这本书",
        name: detail.name || "这个人物",
        description: detail.description ?? "",
      });
    });
    const offAsk = onBookdesk("bookdesk:ask-selection", (detail) => {
      if (!detail?.bookId || !detail.selection) return;
      const mode =
        detail.mode === "explain" || detail.mode === "translate"
          ? detail.mode
          : "ask";
      openAskRequest({
        bookId: detail.bookId,
        bookTitle: detail.bookTitle || "这本书",
        mode,
        selection: detail.selection,
      });
    });
    const offLookup = onBookdesk("bookdesk:lookup-word", (detail) => {
      if (!detail?.word) return;
      setLookup({
        word: detail.word,
        sentence: detail.sentence ?? "",
        bookTitle: detail.bookTitle ?? "",
      });
    });
    const offShare = onBookdesk("bookdesk:share-card", (detail) => {
      if (!detail?.quote?.trim()) return;
      const book = booksRef.current.find((item) => item.id === detail.bookId);
      setShareRequest({
        ...detail,
        bookTitle: book?.title || detail.bookTitle || "未命名书籍",
        author: book?.author ?? detail.author ?? null,
        color: detail.color || "yellow",
      });
    });
    const offExport = onBookdesk("bookdesk:export-book", (detail) => {
      if (!detail?.bookId) return;
      setExportBookId(detail.bookId);
    });
    return () => {
      offChat();
      offAsk();
      offLookup();
      offShare();
      offExport();
    };
  }, [openAskRequest, openChatTarget]);

  // 全屏阅读里看不到画布，生成摘录卡或图解卡后回一句，免得以为没生效。
  useEffect(() => {
    const offQuote = onBookdesk("bookdesk:quote-card-added", () => {
      if (reader) toast("已放到书桌");
    });
    const offDiagram = onBookdesk("bookdesk:diagram-card-added", (detail) => {
      toast(detail?.updated ? "已更新书桌上的图解卡" : "图解卡已放到书桌");
    });
    const offPreviewDiagram = onBookdesk("bookdesk:preview-diagram", (detail) => {
      if (!detail?.script) return;
      setDiagramPreview(detail);
    });
    const offToast = onBookdesk("bookdesk:toast", (detail) => {
      if (detail?.message) toast(detail.message, detail.kind ?? "info");
    });
    return () => {
      offQuote();
      offDiagram();
      offPreviewDiagram();
      offToast();
    };
  }, [reader, toast]);

  const addTextCard = useCallback(() => {
    emitBookdesk("bookdesk:add-text-card");
  }, []);

  const addImageCard = useCallback(async () => {
    const boardId = activeBoardIdRef.current;
    try {
      const relPath = await Library.pickImage();
      if (!relPath) return;
      if (activeBoardIdRef.current !== boardId) {
        toast("画布已切换，请在目标画布重新选择图片。");
        return;
      }
      emitBookdesk("bookdesk:add-image-card", { relPath, boardId });
    } catch (err) {
      toast(`选择图片失败：${errorText(err)}`, "error");
    }
  }, [toast]);

  return (
    <div className="app">
      {reader ? null : (
        <TopBar
          activeView={activeView}
          bookCount={books.length}
          boards={boards}
          activeBoardId={board?.id ?? ""}
          boardName={board?.name ?? "我的画布"}
          highlightCount={highlightCount}
          searchOpen={searchOpen}
          settingsOpen={settingsOpen}
          uiTheme={uiTheme}
          onToggleTheme={toggleUiTheme}
          onSwitchView={(view) => {
            closeOverlays({ closeDiagramGen: true });
            setActiveView(view);
          }}
          onAddBook={() => void runImport()}
          onOpenBoards={() => void refreshBoards()}
          onSwitchBoard={(id) => void switchBoard(id)}
          onCreateBoard={() => void createBoard()}
          onRenameBoard={(id, name) => void renameBoard(id, name)}
          onDeleteBoard={(id) => void deleteBoard(id)}
          onSetBoardFolder={setBoardFolder}
          onOpenExcerpts={toggleExcerpts}
          onImportNotes={() => void importNotes()}
          onOpenSearch={toggleSearch}
          onOpenReader={() => {
            const target = readerTarget();
            if (target) void openReader(target);
          }}
          canRead={books.length > 0}
          onOpenSettings={() => {
            closeOverlays({ keep: "settings" });
            setSettingsOpen((v) => !v);
          }}
          onOpenChat={openChatCenter}
        />
      )}
      <div className="app-body">
        <div
          className="desk-layer"
          inert={Boolean(reader) || activeView === "library"}
          aria-hidden={Boolean(reader) || activeView === "library"}
        >
          <Toolbar
            tool={tool}
            onSelect={setTool}
            onAddTextCard={addTextCard}
            onAddImageCard={() => void addImageCard()}
            onAddSection={() => emitBookdesk("bookdesk:add-section")}
            onAddBook={() => void runImport()}
            onPickBook={() => {
              closeOverlays({ keep: "picker" });
              setBookPickerOpen(true);
            }}
            onOpenLibrary={() => {
              closeOverlays({ closeDiagramGen: true });
              setActiveView("library");
            }}
            onFitView={() => emitBookdesk("bookdesk:fit-view")}
            onCreateBoard={() => void createBoard()}
            onGenerateImage={showImageGenerator}
            onGenerateDiagram={toggleDiagramGenerator}
            diagramOpen={diagramGenOpen}
          />
          {board && boardState ? (
            <ErrorBoundary variant="panel" title="画布显示遇到问题" resetKey={board.id}>
              <CanvasBoard
                key={board.id}
                tool={tool}
                board={board}
                initialNodes={boardState.nodes}
                initialEdges={boardState.edges}
                initialViewport={boardState.viewport}
                hasStoredViewport={boardState.stored}
                hasBooks={books.length > 0}
                darkMode={uiTheme === "dark"}
                readerSettings={readerSettings}
                onAddBook={() => void runImport()}
                onOpenLibrary={() => {
                  closeOverlays({ keep: "picker" });
                  setBookPickerOpen(true);
                }}
                onSaveError={saveError}
              />
            </ErrorBoundary>
          ) : boardLoadError ? (
            <div className="canvas-wrap">
              <div className="canvas-empty">
                <div className="canvas-empty-card">
                  <h2>无法打开画布</h2>
                  <p>{boardLoadError}</p>
                  <div className="canvas-empty-actions">
                    <button
                      className="primary-button"
                      onClick={() => setBoardRetrySeq((n) => n + 1)}
                    >
                      重试
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="canvas-wrap canvas-loading">正在打开画布…</div>
          )}
        </div>
        {libraryMounted ? (
          <div
            className={`library-layer ${activeView === "library" ? "is-open" : ""}`}
            inert={Boolean(reader) || activeView !== "library"}
            aria-hidden={Boolean(reader) || activeView !== "library"}
          >
            <ErrorBoundary variant="panel" title="书架显示遇到问题">
              <Suspense fallback={null}>
                <LibraryView
                  books={books}
                  progressByBook={progressByBook}
                  highlightCounts={highlightCounts}
                  boards={boards}
                  activeBoardId={board?.id ?? ""}
                  boardBookIds={boardBookIds}
                  activeBoardName={board?.name ?? "我的画布"}
                  onRead={(book) => void openReader(book.id)}
                  onAddToBoard={addBookToBoard}
                  onJumpToBoard={(boardId, book) => void jumpToBookOnBoard(boardId, book)}
                  onAddManyToBoard={addManyBooksToBoard}
                  onSetCollection={setBookCollection}
                  onSetManyCollection={setManyBookCollection}
                  onImport={() => void runImport()}
                  onImportFolder={() => void importFolder()}
                  onEditBook={(book) => setEditingBook(book)}
                  onDelete={(book) => void handleDeleteBook(book)}
                  onDeleteMany={(targets) => void handleDeleteManyBooks(targets)}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        ) : null}
        {reader ? (
          <ErrorBoundary
            variant="panel"
            title="阅读器遇到问题"
            resetKey={`${reader.book.id}:${reader.initialCfi ?? "start"}`}
          >
            <Suspense fallback={null}>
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
                onOpenBookPicker={() => {
                  closeOverlays({ keep: "picker" });
                  setBookPickerOpen(true);
                }}
                backLabel={activeView === "library" ? "书架" : "书桌"}
              />
            </Suspense>
          </ErrorBoundary>
        ) : null}
        {bookPickerMounted ? (
          <Suspense fallback={null}>
            <BookPickerModal
              open={bookPickerOpen}
              mode={reader ? "reader" : "desk"}
              books={books}
              progressByBook={progressByBook}
              boardBookIds={boardBookIds}
              currentReaderBookId={reader?.book.id ?? null}
              onClose={() => setBookPickerOpen(false)}
              onAddToBoard={addBookToBoard}
              onRead={(book) => void openReader(book.id)}
              onOpenFullLibrary={() => {
                if (reader) closeReader();
                setActiveView("library");
              }}
              onImport={() => void runImport()}
            />
          </Suspense>
        ) : null}
        {excerptsMounted ? (
          <Suspense fallback={null}>
            <ExcerptsPanel
              open={excerptsOpen}
              books={books}
              onClose={() => setExcerptsOpen(false)}
              onOpenHighlight={openHighlight}
              onSendToBoard={sendExcerptToBoard}
            />
          </Suspense>
        ) : null}
        {searchMounted ? (
          <Suspense fallback={null}>
            <SearchPanel
              open={searchOpen}
              books={books}
              onClose={() => setSearchOpen(false)}
              onOpenHit={openSearchHit}
            />
          </Suspense>
        ) : null}
        {chatMounted ? (
          <Suspense fallback={null}>
            <ChatPanel
              open={chatDrawerOpen}
              target={chatTarget}
              books={books}
              onClose={() => {
                setChatOpen(false);
                setChatTarget(null);
              }}
              onBack={() => setChatTarget(null)}
              onOpenTarget={openChatTarget}
              onOpenAsk={openAskRequest}
            />
          </Suspense>
        ) : null}
        {askMounted ? (
          <Suspense fallback={null}>
            <AskPanel request={askRequest} onClose={() => setAskRequest(null)} />
          </Suspense>
        ) : null}
        {imageGenMounted ? (
          <Suspense fallback={null}>
            <ImageGenPanel
              open={imageGenOpen}
              boardId={board?.id}
              onClose={() => setImageGenOpen(false)}
            />
          </Suspense>
        ) : null}
        {diagramGenMounted ? (
          <Suspense fallback={null}>
            <DiagramGenPanel
              open={diagramGenOpen}
              boardId={board?.id}
              books={books}
              activeBookId={activeBookId}
              boardBookIds={boardBookIds}
              onClose={() => setDiagramGenOpen(false)}
            />
          </Suspense>
        ) : null}
        {settingsMounted ? (
          <Suspense fallback={null}>
            <SettingsPanel open={settingsOpen} onClose={() => setSettingsOpen(false)} />
          </Suspense>
        ) : null}
        {lookupMounted ? (
          <Suspense fallback={null}>
            <LookupPanel request={lookup} onClose={() => setLookup(null)} />
          </Suspense>
        ) : null}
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

      {shareRequest ? (
        <Suspense fallback={null}>
          <ShareCardDialog
            request={shareRequest}
            onClose={() => setShareRequest(null)}
            onDone={(message) => toast(message)}
            onError={(message) => toast(message, "error")}
          />
        </Suspense>
      ) : null}
      {exportBookId ? (
        <Suspense fallback={null}>
          <BookExportDialog
            bookId={exportBookId}
            onClose={() => setExportBookId(null)}
            onDone={(message) => toast(message)}
            onError={(message) => toast(message, "error")}
          />
        </Suspense>
      ) : null}
      {editingBook ? (
        <Suspense fallback={null}>
          <BookEditDialog
            book={editingBook}
            collections={allCollections}
            onClose={() => setEditingBook(null)}
            onUpdated={handleBookUpdated}
            onNotice={(message, kind) => toast(message, kind)}
          />
        </Suspense>
      ) : null}
      {diagramPreviewMounted ? (
        <Suspense fallback={null}>
          <DiagramLightbox
            request={diagramPreview}
            onClose={() => setDiagramPreview(null)}
            onNotice={(message, kind) => toast(message, kind)}
          />
        </Suspense>
      ) : null}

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
