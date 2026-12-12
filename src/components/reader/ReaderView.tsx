import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  ArrowLeft,
  Bookmark as BookmarkIcon,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FileOutput,
  FoldHorizontal,
  Languages,
  Library,
  LibraryBig,
  List,
  Loader2,
  MessageCircle,
  NotebookText,
  Search as SearchIcon,
  TriangleAlert,
  Type,
  UnfoldHorizontal,
} from "lucide-react";
import { Characters, Reading, type Bookmark, type Character, type ReadingSettings } from "../../mygo";
import {
  getLoadedConvertHan,
  loadConvertHan,
  type ConvertHanFn,
} from "../../lib/hanLoader";
import { emitBookdesk } from "../../lib/events";
import type { RevealTarget } from "../../lib/reveal";
import FindPopover from "./FindPopover";
import CommentPopover from "./CommentPopover";
import ReaderSettingsPanel from "./ReaderSettingsPanel";
import ExplainPopover from "./ExplainPopover";
import SelectionMenu from "./SelectionMenu";
import TocPopover from "./TocPopover";
import {
  DEFAULT_READER_SETTINGS,
  FULL_COLUMN_WIDTH,
  isFullColumnWidth,
  resolveReaderPageWidth,
} from "./settings";
import { useEpubReader, type ReaderProgress } from "./useEpubReader";

export interface ReaderBook {
  id: string;
  title: string;
  author: string | null;
}

interface Props {
  book: ReaderBook;
  settings: ReadingSettings;
  initialCfi: string | null;
  initialSpineIndex: number;
  initialPercent: number;
  initialReveal: RevealTarget | null;
  onSettingsChange: (patch: Partial<ReadingSettings>) => void;
  onClose: () => void;
  onProgress: (progress: ReaderProgress) => void;
  onOpenExcerpts: () => void;
  onOpenSearch: () => void;
  onOpenBookPicker?: () => void;
  backLabel?: string;
}

/** 全屏阅读：一本书占满主区域，和书卡共用同一个 epub.js 引擎。 */
export default function ReaderView({
  book,
  settings,
  initialCfi,
  initialSpineIndex,
  initialPercent,
  initialReveal,
  onSettingsChange,
  onClose,
  onProgress,
  onOpenExcerpts,
  onOpenSearch,
  onOpenBookPicker,
  backLabel = "书桌",
}: Props) {
  const readerRef = useRef<HTMLElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const lastNonFullWidthRef = useRef(
    isFullColumnWidth(settings.columnWidth)
      ? DEFAULT_READER_SETTINGS.columnWidth
      : settings.columnWidth,
  );
  if (!isFullColumnWidth(settings.columnWidth)) {
    lastNonFullWidthRef.current = settings.columnWidth;
  }
  const [tocOpen, setTocOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [charactersOpen, setCharactersOpen] = useState(false);
  const [characters, setCharacters] = useState<Character[] | null>(null);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [convertFn, setConvertFn] = useState<ConvertHanFn | null>(() => getLoadedConvertHan());
  const [pageElWidth, setPageElWidth] = useState(0);
  const [scrubPreview, setScrubPreview] = useState<{
    ratio: number;
    index: number;
    label: string;
  } | null>(null);

  useEffect(() => {
    readerRef.current?.focus({ preventScroll: true });
  }, [book.id]);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve()
      .then(() => Reading.listBookmarks(book.id))
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setBookmarks(list);
      })
      .catch(() => {
        if (!cancelled) setBookmarks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [book.id]);

  useEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    const sync = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      setPageElWidth((prev) => (prev === next ? prev : next));
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const reader = useEpubReader(hostRef, {
    bookId: book.id,
    title: book.title,
    initialCfi,
    initialSpineIndex,
    initialPercent,
    initialReveal,
    settings,
    mode: "reader",
    onProgress,
  });

  const openCharacters = () => {
    setSettingsOpen(false);
    setFindOpen(false);
    setTocOpen(false);
    if (charactersOpen) {
      setCharactersOpen(false);
      return;
    }
    setCharactersOpen(true);
    setCharacters(null);
    void Characters.list(book.id)
      .then((list) => setCharacters(list))
      .catch(() => setCharacters([]));
  };

  const startChat = (character: Character) => {
    setCharactersOpen(false);
    emitBookdesk("bookdesk:open-chat", {
      characterId: character.id,
      bookId: character.bookId,
      bookTitle: book.title,
      name: character.name,
      description: character.description ?? "",
    });
  };

  const spread = settings.spread && !settings.vertical;
  const spreadActive = spread && pageElWidth >= 700;
  const isFullWidth = isFullColumnWidth(settings.columnWidth);
  const pageWidthStyle = resolveReaderPageWidth(settings.columnWidth, spread);
  const toggleFullWidth = () => {
    if (isFullWidth) {
      onSettingsChange({ columnWidth: lastNonFullWidthRef.current });
    } else {
      onSettingsChange({ columnWidth: FULL_COLUMN_WIDTH });
    }
  };
  useEffect(() => {
    if (settings.convert === "none" || convertFn) return;
    let cancelled = false;
    void loadConvertHan().then((fn) => {
      if (!cancelled) setConvertFn(() => fn);
    });
    return () => {
      cancelled = true;
    };
  }, [settings.convert, convertFn]);

  const convertText = useCallback(
    (text: string) =>
      settings.convert !== "none" && convertFn ? convertFn(text, settings.convert) : text,
    [settings.convert, convertFn],
  );

  const displayChapter = reader.chapter ? convertText(reader.chapter) : "";
  const displayToc = useMemo(
    () =>
      reader.toc.map((entry) => ({
        ...entry,
        label: convertText(entry.label),
      })),
    [reader.toc, convertText],
  );
  const activeBookmark = reader.currentCfi
    ? (bookmarks.find((bm) => bm.cfi === reader.currentCfi) ?? null)
    : null;

  const toggleBookmark = async () => {
    if (reader.status !== "ready" || !reader.currentCfi) return;
    if (activeBookmark) {
      try {
        await Reading.deleteBookmark(activeBookmark.id);
        setBookmarks((list) => list.filter((bm) => bm.id !== activeBookmark.id));
        emitBookdesk("bookdesk:toast", { message: "已移除书签" });
      } catch {
        emitBookdesk("bookdesk:toast", { message: "移除书签失败", kind: "error" });
      }
      return;
    }
    try {
      const saved = await Reading.addBookmark({
        bookId: book.id,
        cfi: reader.currentCfi,
        spineIndex: reader.page.index,
        pageLabel: displayChapter || null,
        excerpt: null,
      });
      setBookmarks((list) => [saved, ...list.filter((bm) => bm.id !== saved.id)]);
      emitBookdesk("bookdesk:toast", { message: "已添加书签" });
    } catch {
      emitBookdesk("bookdesk:toast", { message: "添加书签失败", kind: "error" });
    }
  };

  const removeBookmark = async (id: string) => {
    try {
      await Reading.deleteBookmark(id);
      setBookmarks((list) => list.filter((bm) => bm.id !== id));
    } catch {
      emitBookdesk("bookdesk:toast", { message: "移除书签失败", kind: "error" });
    }
  };

  const percentText = `${Math.round(reader.page.percent * 100)}%`;
  const chapterPageLabel = (() => {
    const { chapterPage, chapterEndPage, chapterTotal } = reader.page;
    if (chapterTotal <= 0 || chapterPage <= 0) return "";
    if (chapterEndPage > chapterPage) {
      return `本章 ${chapterPage}–${chapterEndPage} / ${chapterTotal} 页`;
    }
    return `本章 ${chapterPage} / ${chapterTotal} 页`;
  })();
  const resolveScrubPoint = (event: MouseEvent<HTMLDivElement>) => {
    const total = reader.page.total;
    if (total <= 0) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const index = Math.min(total - 1, Math.floor(ratio * total));
    const rawLabel = reader.spineChapters[index]?.label ?? "";
    const label = rawLabel
      ? convertText(rawLabel)
      : `第 ${index + 1} 章`;
    return { ratio, index, label };
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f") {
        if (reader.status !== "ready" || document.querySelector(".share-layer")) return;
        event.preventDefault();
        setSettingsOpen(false);
        setTocOpen(false);
        setCharactersOpen(false);
        setFindOpen((v) => !v);
        return;
      }
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (settingsOpen) {
        event.preventDefault();
        setSettingsOpen(false);
        return;
      }
      if (findOpen) {
        event.preventDefault();
        setFindOpen(false);
        return;
      }
      if (tocOpen) {
        event.preventDefault();
        setTocOpen(false);
        return;
      }
      if (charactersOpen) {
        event.preventDefault();
        setCharactersOpen(false);
        return;
      }
      if (reader.selection) {
        event.preventDefault();
        reader.dismissSelection();
        return;
      }
      if (reader.hover) {
        event.preventDefault();
        reader.dismissHover();
        return;
      }
      // 全局抽屉、查词浮层或弹窗打开时，不直接退出全屏阅读。
      if (document.querySelector(".drawer.is-open, .lookup-panel, .share-layer, .book-picker-layer")) {
        return;
      }
      if (settings.zen) {
        event.preventDefault();
        onSettingsChange({ zen: false });
        return;
      }
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    reader.status,
    settingsOpen,
    findOpen,
    tocOpen,
    charactersOpen,
    reader.selection,
    reader.hover,
    reader.dismissSelection,
    reader.dismissHover,
    settings.zen,
    onSettingsChange,
    onClose,
  ]);

  return (
    <section
      ref={readerRef}
      tabIndex={-1}
      className={`reader-overlay theme-${settings.theme}${settings.zen ? " is-zen" : ""}${
        spread ? " is-spread" : ""
      }${spreadActive ? " is-spread-active" : ""}${isFullWidth ? " is-full-width" : ""}`}
      aria-label="全屏阅读"
    >
      {settings.zen ? null : (
        <header className="reader-top">
          <button className="reader-back" onClick={onClose} title={`回到${backLabel}（Esc）`}>
            <ArrowLeft size={16} />
            <span>{backLabel}</span>
          </button>
          <div className="reader-heading">
            <span className="reader-title">{book.title}</span>
            <span className="reader-sub">
              {book.author || "未知作者"}
              {displayChapter ? ` · ${displayChapter}` : ""}
            </span>
          </div>
          <div className="reader-tools">
            <div className="reader-tool-wrap">
              <button
                className={`reader-tool ${charactersOpen ? "is-active" : ""}`}
                title="伴读：和书里的人物对话"
                onClick={openCharacters}
              >
                <MessageCircle size={16} />
              </button>
              {charactersOpen ? (
                <div className="reader-char-popover" role="dialog" aria-label="伴读">
                  <div className="reader-char-head">伴读</div>
                  {characters === null ? (
                    <div className="reader-char-empty">正在读取人物…</div>
                  ) : characters.length === 0 ? (
                    <div className="reader-char-empty">
                      还没有人物。在书里划选一个人名，点「人物」就会建一张人物卡。
                    </div>
                  ) : (
                    characters.map((character) => (
                      <button
                        key={character.id}
                        className="reader-char-row"
                        onClick={() => startChat(character)}
                      >
                        <span className="reader-char-name">{character.name}</span>
                        {character.description ? (
                          <span className="reader-char-desc">{character.description}</span>
                        ) : null}
                      </button>
                    ))
                  )}
                </div>
              ) : null}
            </div>
            <button
              className="reader-tool"
              title="导出这本书的公开页"
              onClick={() => {
                setSettingsOpen(false);
                setFindOpen(false);
                setTocOpen(false);
                setCharactersOpen(false);
                emitBookdesk("bookdesk:export-book", { bookId: book.id });
              }}
            >
              <FileOutput size={16} />
            </button>
            <button
              className="reader-tool"
              title="摘录"
              onClick={() => {
                setSettingsOpen(false);
                setFindOpen(false);
                setTocOpen(false);
                setCharactersOpen(false);
                onOpenExcerpts();
              }}
            >
              <NotebookText size={16} />
            </button>
            {onOpenBookPicker ? (
              <button
                className="reader-tool"
                title="切换书籍（⌘K）"
                onClick={() => {
                  setSettingsOpen(false);
                  setFindOpen(false);
                  setTocOpen(false);
                  setCharactersOpen(false);
                  onOpenBookPicker();
                }}
              >
                <Library size={16} />
              </button>
            ) : null}
            <button
              className="reader-tool"
              title="跨书搜索"
              onClick={() => {
                setSettingsOpen(false);
                setFindOpen(false);
                setTocOpen(false);
                setCharactersOpen(false);
                onOpenSearch();
              }}
            >
              <LibraryBig size={16} />
            </button>
            <span className="reader-tool-sep" aria-hidden="true" />
            <button
              className={`reader-tool ${isFullWidth ? "is-active" : ""}`}
              title={isFullWidth ? "恢复栏宽" : "铺满窗口"}
              aria-pressed={isFullWidth}
              onClick={toggleFullWidth}
            >
              {isFullWidth ? <FoldHorizontal size={16} /> : <UnfoldHorizontal size={16} />}
            </button>
            <button
              className={`reader-tool ${spread ? "is-active" : ""}`}
              title={
                settings.vertical
                  ? "竖排时不分双页"
                  : spread
                    ? "切换单页"
                    : "双页对开"
              }
              aria-pressed={spread}
              disabled={settings.vertical}
              onClick={() => onSettingsChange({ spread: !settings.spread })}
            >
              <Columns2 size={16} />
            </button>
            <button
              className={`reader-tool ${settingsOpen ? "is-active" : ""}`}
              title="阅读设置"
              onClick={() => {
                setFindOpen(false);
                setTocOpen(false);
                setCharactersOpen(false);
                setSettingsOpen((v) => !v);
              }}
            >
              <Type size={16} />
            </button>
            <button
              className={`reader-tool ${findOpen ? "is-active" : ""}`}
              title="书内搜索"
              onClick={() => {
                setSettingsOpen(false);
                setTocOpen(false);
                setCharactersOpen(false);
                setFindOpen((v) => !v);
              }}
              disabled={reader.status !== "ready"}
            >
              <SearchIcon size={16} />
            </button>
            <button
              className={`reader-tool ${activeBookmark ? "is-active" : ""}`}
              title={activeBookmark ? "移除当前页书签" : "收藏当前页书签"}
              onClick={() => void toggleBookmark()}
              disabled={reader.status !== "ready" || !reader.currentCfi}
            >
              <BookmarkIcon size={16} fill={activeBookmark ? "currentColor" : "none"} />
            </button>
            <button
              className={`reader-tool ${tocOpen ? "is-active" : ""}`}
              title="目录与书签"
              onClick={() => {
                setSettingsOpen(false);
                setFindOpen(false);
                setCharactersOpen(false);
                setTocOpen((v) => !v);
              }}
              disabled={reader.status !== "ready"}
            >
              <List size={16} />
            </button>
          </div>
        </header>
      )}

      <main className="reader-main">
        <button
          className="reader-side-turn is-prev"
          title="上一页（← / Page Up / 滚轮上翻）"
          aria-label="上一页"
          onClick={() => reader.turn("prev")}
          disabled={reader.status !== "ready" || reader.page.atStart}
        >
          <ChevronLeft size={22} />
        </button>

        <div ref={pageRef} className="reader-page" style={{ width: pageWidthStyle }}>
          <div ref={hostRef} className="epub-viewport" />
          {reader.status === "loading" ? (
            <div className="reader-state">
              <Loader2 size={18} className="spin" />
              <span>正在打开书籍…</span>
            </div>
          ) : null}
          {reader.status === "error" ? (
            <div className="reader-state is-error">
              <TriangleAlert size={18} />
              <span>无法打开这本书</span>
              <small>{reader.error}</small>
              <button className="reader-retry" onClick={reader.retry}>
                重试
              </button>
            </div>
          ) : null}
          {reader.selection ? (
            <SelectionMenu selection={reader.selection} onAction={reader.runAction} />
          ) : null}
          {reader.explain ? (
            <ExplainPopover
              session={reader.explain}
              onClose={reader.closeExplain}
              onSave={reader.saveExplain}
            />
          ) : null}
          {reader.comment ? (
            <CommentPopover
              draft={reader.comment}
              onSave={reader.saveComment}
              onDismiss={reader.dismissComment}
            />
          ) : null}
          {reader.hover ? (
            <div
              className={`hover-popover ${reader.hover.flip ? "is-flipped" : ""}`}
              style={{ left: reader.hover.x, top: reader.hover.y }}
              onMouseDown={(event) => event.preventDefault()}
            >
              <span className="hover-word">{reader.hover.word}</span>
              <button
                onClick={() => {
                  const current = reader.hover;
                  reader.dismissHover();
                  if (!current) return;
                  emitBookdesk("bookdesk:lookup-word", {
                    word: current.word,
                    sentence: current.sentence,
                    bookTitle: book.title,
                  });
                }}
              >
                <Languages size={13} />
                查词
              </button>
            </div>
          ) : null}
        </div>

        <button
          className="reader-side-turn is-next"
          title="下一页（→ / Page Down / 空格 / 滚轮下翻）"
          aria-label="下一页"
          onClick={() => reader.turn("next")}
          disabled={reader.status !== "ready" || reader.page.atEnd}
        >
          <ChevronRight size={22} />
        </button>

        <FindPopover
          bookId={book.id}
          open={findOpen}
          onClose={() => setFindOpen(false)}
          onReveal={reader.reveal}
        />
        {tocOpen ? (
          <TocPopover
            toc={displayToc}
            currentHref={reader.currentHref}
            bookmarks={bookmarks}
            onClose={() => setTocOpen(false)}
            onJump={(href) => {
              setTocOpen(false);
              reader.jumpTo(href);
            }}
            onJumpBookmark={(cfi) => {
              setTocOpen(false);
              reader.jumpTo(cfi);
            }}
            onDeleteBookmark={(id) => void removeBookmark(id)}
          />
        ) : null}

        {settings.zen && reader.status === "ready" ? (
          <div className="reader-zen-progress" aria-hidden="true">
            {displayChapter ? (
              <span className="reader-zen-chapter">{displayChapter}</span>
            ) : null}
            {chapterPageLabel ? <span>{chapterPageLabel}</span> : null}
            <span>{percentText}</span>
          </div>
        ) : null}
      </main>

      {settings.zen ? null : (
        <footer className="reader-foot">
          <button
            className="page-button"
            title="上一页（← / Page Up）"
            aria-keyshortcuts="ArrowLeft PageUp"
            onClick={() => reader.turn("prev")}
            disabled={reader.status !== "ready"}
          >
            <ChevronLeft size={16} />
          </button>
          <div className="reader-progress">
            <span className="reader-progress-meta">
              {reader.page.total > 0
                ? `${reader.page.index + 1} / ${reader.page.total} 章`
                : "—"}
              {chapterPageLabel ? ` · ${chapterPageLabel}` : ""}
            </span>
            <div
              className={`reader-progress-bar${
                reader.status === "ready" && reader.page.total > 0 ? " is-interactive" : ""
              }`}
              title={
                reader.status === "ready" && reader.page.total > 0
                  ? "点击跳转章节"
                  : undefined
              }
              onMouseMove={(event) => {
                if (reader.status !== "ready") return;
                const point = resolveScrubPoint(event);
                if (point) setScrubPreview(point);
              }}
              onMouseLeave={() => setScrubPreview(null)}
              onClick={(event) => {
                if (reader.status !== "ready") return;
                const point = resolveScrubPoint(event);
                if (!point) return;
                setScrubPreview(null);
                reader.jumpToIndex(point.index);
                readerRef.current?.focus({ preventScroll: true });
              }}
            >
              {scrubPreview ? (
                <div
                  className="reader-progress-tip"
                  style={{ left: `${Math.min(90, Math.max(10, scrubPreview.ratio * 100))}%` }}
                >
                  <span>{scrubPreview.label}</span>
                  <small>{Math.round(scrubPreview.ratio * 100)}%</small>
                </div>
              ) : null}
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{ width: `${Math.round(reader.page.percent * 100)}%` }}
                />
              </div>
            </div>
            <span className="reader-progress-pct">{percentText}</span>
          </div>
          <button
            className="page-button"
            title="下一页（→ / Page Down / 空格）"
            aria-keyshortcuts="ArrowRight PageDown Space"
            onClick={() => reader.turn("next")}
            disabled={reader.status !== "ready"}
          >
            <ChevronRight size={16} />
          </button>
        </footer>
      )}

      {settings.zen ? (
        <div className="reader-zen-bar">
          <button
            title="阅读设置"
            onClick={() => setSettingsOpen((v) => !v)}
            className={settingsOpen ? "is-active" : ""}
          >
            <Type size={14} />
          </button>
          <button onClick={() => onSettingsChange({ zen: false })}>退出禅意</button>
        </div>
      ) : null}

      {settingsOpen ? (
        <ReaderSettingsPanel
          settings={settings}
          bookTitle={book.title}
          onChange={onSettingsChange}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
    </section>
  );
}
