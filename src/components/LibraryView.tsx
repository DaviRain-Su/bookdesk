import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  BookPlus,
  Check,
  CheckSquare,
  FileOutput,
  FolderInput,
  Highlighter,
  LayoutGrid,
  List,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Square,
  Trash2,
  X,
} from "lucide-react";
import type { BookProgress } from "../mygo";
import type { BoardOption } from "./TopBar";
import { emitBookdesk } from "../lib/events";
import {
  coverSrc,
  fallbackCoverTone,
  groupByNamedBucket,
  loadLibraryLayout,
  saveLibraryLayout,
  type LibraryBook,
  type LibraryLayout,
} from "../lib/library";
import {
  bookReadingStatus,
  COLLECTION_ALL,
  COLLECTION_UNGROUPED,
  continueReadingBooks,
  filterAndSortBooks,
  libraryStats,
  type LibrarySort,
  type LibraryStatusFilter,
} from "../lib/libraryFilter";

interface Props {
  books: LibraryBook[];
  progressByBook: Record<string, BookProgress>;
  highlightCounts: Record<string, number>;
  boards: BoardOption[];
  activeBoardId: string;
  boardBookIds: string[];
  activeBoardName: string;
  onRead: (book: LibraryBook) => void;
  onAddToBoard: (book: LibraryBook) => void;
  onJumpToBoard: (boardId: string, book: LibraryBook) => void;
  onAddManyToBoard: (books: LibraryBook[]) => void;
  onSetCollection: (bookId: string, collection: string) => void;
  onSetManyCollection: (bookIds: string[], collection: string) => void;
  onImport: () => void;
  onImportFolder: () => void;
  onEditBook: (book: LibraryBook) => void;
  onDelete: (book: LibraryBook) => void;
  onDeleteMany: (books: LibraryBook[]) => void;
}

const STATUS_OPTIONS: { id: LibraryStatusFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "reading", label: "在读" },
  { id: "unread", label: "未读" },
  { id: "finished", label: "已读" },
];

function BookCover({
  book,
  size = "card",
}: {
  book: LibraryBook;
  size?: "hero" | "card" | "list";
}) {
  const src = coverSrc(book);
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [src]);

  if (src && !broken) {
    return (
      <div className={`shelf-cover is-${size}`}>
        <img
          src={src}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setBroken(true)}
        />
        <span className="shelf-cover-spine" aria-hidden />
      </div>
    );
  }

  const tone = fallbackCoverTone(book.title);
  return (
    <div
      className={`shelf-cover is-${size} is-fallback`}
      style={{
        backgroundColor: tone.bg,
        borderColor: tone.border,
        color: tone.ink,
      }}
    >
      <span className="shelf-cover-spine" aria-hidden />
      <div className="shelf-cover-frame" style={{ borderColor: tone.border }}>
        <span className="shelf-cover-rule" style={{ backgroundColor: tone.accent }} />
        <span className="shelf-cover-title">{book.title}</span>
        {size !== "list" && book.author ? (
          <span className="shelf-cover-author" style={{ color: tone.accent }}>
            {book.author}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function CollectionPopover({
  current,
  collections,
  onSelect,
  onClose,
}: {
  current: string | null;
  collections: string[];
  onSelect: (name: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState("");
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (!boxRef.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  const normalized = (current ?? "").trim();

  return (
    <div
      className="shelf-popover"
      ref={boxRef}
      role="dialog"
      aria-label="移到合集"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="shelf-popover-head">移到合集</div>
      <div className="shelf-popover-chips">
        <button
          type="button"
          className={normalized === "" ? "is-active" : ""}
          onClick={() => {
            onSelect("");
            onClose();
          }}
        >
          未分组
        </button>
        {collections.map((name) => (
          <button
            key={name}
            type="button"
            className={normalized === name ? "is-active" : ""}
            onClick={() => {
              onSelect(name);
              onClose();
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <form
        className="shelf-popover-new"
        onSubmit={(event) => {
          event.preventDefault();
          const name = value.trim();
          if (!name) return;
          onSelect(name);
          onClose();
        }}
      >
        <input
          value={value}
          autoFocus
          spellCheck={false}
          placeholder="新建合集名…"
          onChange={(event) => setValue(event.target.value)}
        />
        <button type="submit">确定</button>
      </form>
    </div>
  );
}

const LibraryView = memo(function LibraryView({
  books,
  progressByBook,
  highlightCounts,
  boards,
  activeBoardId,
  boardBookIds,
  activeBoardName,
  onRead,
  onAddToBoard,
  onJumpToBoard,
  onAddManyToBoard,
  onSetCollection,
  onSetManyCollection,
  onImport,
  onImportFolder,
  onEditBook,
  onDelete,
  onDeleteMany,
}: Props) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<LibraryStatusFilter>("all");
  const [collection, setCollection] = useState<string>(COLLECTION_ALL);
  const [sort, setSort] = useState<LibrarySort>("recent");
  const [layout, setLayout] = useState<LibraryLayout>(() => loadLibraryLayout());
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchMoveOpen, setBatchMoveOpen] = useState(false);
  const [activePopover, setActivePopover] = useState<{
    bookId: string;
    kind: "move" | "more" | "boards";
  } | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    saveLibraryLayout(layout);
  }, [layout]);

  const boardBookSet = useMemo(() => new Set(boardBookIds), [boardBookIds]);
  const boardsByBookId = useMemo(() => {
    const map = new Map<string, BoardOption[]>();
    for (const board of boards) {
      const ids = board.id === activeBoardId ? boardBookIds : (board.bookIds ?? []);
      for (const id of ids) {
        const list = map.get(id);
        if (list) list.push(board);
        else map.set(id, [board]);
      }
    }
    return map;
  }, [boards, activeBoardId, boardBookIds]);
  const stats = useMemo(() => libraryStats(books, progressByBook), [books, progressByBook]);

  const collectionGroups = useMemo(
    () => groupByNamedBucket(books, (b) => b.collection),
    [books],
  );
  const namedCollections = useMemo(
    () => collectionGroups.filter((g) => g.name !== ""),
    [collectionGroups],
  );
  const ungroupedCount = useMemo(
    () => collectionGroups.find((g) => g.name === "")?.items.length ?? 0,
    [collectionGroups],
  );
  const collectionNames = useMemo(
    () => namedCollections.map((g) => g.name),
    [namedCollections],
  );

  // 当前选中的合集在移走/删除最后一本书后自动回到「全部」。
  useEffect(() => {
    if (collection === COLLECTION_ALL) return;
    if (collection === COLLECTION_UNGROUPED) {
      if (ungroupedCount === 0 || namedCollections.length === 0) {
        setCollection(COLLECTION_ALL);
      }
      return;
    }
    if (!collectionNames.includes(collection)) {
      setCollection(COLLECTION_ALL);
    }
  }, [collection, collectionNames, namedCollections.length, ungroupedCount]);

  // 同步清理已不存在书的批量选中态。
  useEffect(() => {
    if (!batchMode) return;
    const valid = new Set(books.map((b) => b.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [batchMode, books]);

  useEffect(() => {
    if (activePopover?.kind !== "more" && activePopover?.kind !== "boards") return;
    const onDown = (event: MouseEvent) => {
      if (!moreMenuRef.current?.contains(event.target as Node)) {
        setActivePopover(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setActivePopover(null);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [activePopover]);

  const continueBooks = useMemo(
    () => continueReadingBooks(books, progressByBook, 4),
    [books, progressByBook],
  );

  const shownBooks = useMemo(
    () => filterAndSortBooks(books, progressByBook, { query, sort, status, collection }),
    [books, progressByBook, query, sort, status, collection],
  );

  const isFiltered =
    query.trim() !== "" || status !== "all" || collection !== COLLECTION_ALL;
  const showContinueStrip = !isFiltered && !batchMode && continueBooks.length > 0;

  const toggleSelect = (bookId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(bookId)) next.delete(bookId);
      else next.add(bookId);
      return next;
    });
  };

  const exitBatch = () => {
    setBatchMode(false);
    setSelectedIds(new Set());
    setBatchMoveOpen(false);
  };

  const allShownSelected =
    shownBooks.length > 0 && shownBooks.every((book) => selectedIds.has(book.id));

  const toggleSelectAllShown = () => {
    if (allShownSelected) {
      setSelectedIds(new Set());
      return;
    }
    setSelectedIds(new Set(shownBooks.map((b) => b.id)));
  };

  const selectedBooks = useMemo(
    () => books.filter((b) => selectedIds.has(b.id)),
    [books, selectedIds],
  );

  const formatProgressLabel = (bookId: string) => {
    const progress = progressByBook[bookId];
    const readStatus = bookReadingStatus(progress);
    if (readStatus === "finished") return "已读";
    if (readStatus === "reading") {
      return `${Math.max(1, Math.round((progress?.percent ?? 0) * 100))}%`;
    }
    return "未读";
  };

  return (
    <section className="library-view" aria-label="书架">
      <div className="library-view-inner">
        <header className="library-hero-head">
          <div className="library-hero-title-wrap">
            <h1>书架</h1>
            <p className="library-hero-stats">
              {books.length === 0 ? (
                "把你拥有或有权使用的电子书收入案头"
              ) : isFiltered ? (
                `显示 ${shownBooks.length} / ${books.length} 本`
              ) : (
                <>
                  共 {stats.total} 本
                  {stats.reading > 0 ? ` · 在读 ${stats.reading} 本` : ""}
                  {stats.finished > 0 ? ` · 已读 ${stats.finished} 本` : ""}
                </>
              )}
            </p>
          </div>
          <div className="library-hero-actions">
            {books.length > 0 ? (
              <button
                type="button"
                className={`pill-button ${batchMode ? "is-active" : ""}`}
                onClick={() => {
                  if (batchMode) exitBatch();
                  else {
                    setActivePopover(null);
                    setBatchMode(true);
                  }
                }}
              >
                <CheckSquare size={15} />
                {batchMode ? "完成整理" : "批量整理"}
              </button>
            ) : null}
            <button
              type="button"
              className="pill-button"
              onClick={onImportFolder}
              title="从文件夹批量导入电子书"
            >
              <FolderInput size={15} />
              导入文件夹
            </button>
            <button type="button" className="primary-button" onClick={onImport}>
              <BookPlus size={15} />
              导入电子书
            </button>
          </div>
        </header>

        {showContinueStrip ? (
          <section className="library-continue" aria-label="继续阅读">
            <div className="library-section-head">
              <h2>继续阅读</h2>
              <span>最近翻开的书</span>
            </div>
            <div className="library-continue-grid">
              {continueBooks.map((book) => {
                const progress = progressByBook[book.id];
                const pct = Math.max(1, Math.round((progress?.percent ?? 0) * 100));
                const onBoard = boardBookSet.has(book.id);
                return (
                  <article key={book.id} className="continue-card">
                    <button
                      type="button"
                      className="continue-card-main"
                      onClick={() => onRead(book)}
                      title={`继续阅读《${book.title}》`}
                    >
                      <BookCover book={book} size="hero" />
                      <div className="continue-card-info">
                        <span className="continue-card-title">{book.title}</span>
                        <span className="continue-card-sub">
                          {book.author || "未知作者"}
                          {progress?.chapter ? ` · ${progress.chapter}` : ""}
                        </span>
                        <div className="continue-progress">
                          <div className="continue-progress-track">
                            <span
                              className="continue-progress-fill"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="continue-progress-pct">{pct}%</span>
                        </div>
                      </div>
                    </button>
                    <div className="continue-card-foot">
                      <button
                        type="button"
                        className="continue-btn-read"
                        onClick={() => onRead(book)}
                      >
                        <BookOpen size={13} />
                        继续阅读
                      </button>
                      <button
                        type="button"
                        className="continue-btn-board"
                        onClick={() => onAddToBoard(book)}
                        title={
                          onBoard
                            ? `定位到「${activeBoardName}」里的这本书`
                            : `放到画布「${activeBoardName}」`
                        }
                      >
                        <Plus size={13} />
                        {onBoard ? "在画布查看" : "放到画布"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ) : null}

        {books.length > 0 ? (
          <div className="library-toolbar">
            {namedCollections.length > 0 ? (
              <div className="library-collections" role="tablist" aria-label="书架合集">
                <button
                  type="button"
                  role="tab"
                  aria-selected={collection === COLLECTION_ALL}
                  className={`library-col-tab ${collection === COLLECTION_ALL ? "is-active" : ""}`}
                  onClick={() => setCollection(COLLECTION_ALL)}
                >
                  全部 <span>{books.length}</span>
                </button>
                {namedCollections.map((group) => (
                  <button
                    key={group.name}
                    type="button"
                    role="tab"
                    aria-selected={collection === group.name}
                    className={`library-col-tab ${collection === group.name ? "is-active" : ""}`}
                    onClick={() => setCollection(group.name)}
                  >
                    {group.name} <span>{group.items.length}</span>
                  </button>
                ))}
                {ungroupedCount > 0 ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={collection === COLLECTION_UNGROUPED}
                    className={`library-col-tab ${
                      collection === COLLECTION_UNGROUPED ? "is-active" : ""
                    }`}
                    onClick={() => setCollection(COLLECTION_UNGROUPED)}
                  >
                    未分组 <span>{ungroupedCount}</span>
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className="library-controls-row">
              <div className="library-status-group" role="group" aria-label="阅读状态筛选">
                {STATUS_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`library-status-pill ${status === opt.id ? "is-active" : ""}`}
                    onClick={() => setStatus(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="library-controls-right">
                <div className="library-search-wrap">
                  <Search size={14} className="library-search-icon" />
                  <input
                    className="library-search-input"
                    type="search"
                    placeholder="搜索书名、作者或合集…"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  {query ? (
                    <button
                      type="button"
                      className="library-search-clear"
                      title="清空搜索"
                      onClick={() => setQuery("")}
                    >
                      <X size={13} />
                    </button>
                  ) : null}
                </div>

                <select
                  className="library-sort-select"
                  aria-label="书架排序"
                  value={sort}
                  onChange={(event) => setSort(event.target.value as LibrarySort)}
                >
                  <option value="recent">最近阅读</option>
                  <option value="imported">导入时间</option>
                  <option value="title">书名</option>
                  <option value="progress">阅读进度</option>
                </select>

                <div className="library-layout-switch" role="group" aria-label="书架视图">
                  <button
                    type="button"
                    className={layout === "grid" ? "is-active" : ""}
                    title="封面墙视图"
                    aria-pressed={layout === "grid"}
                    onClick={() => setLayout("grid")}
                  >
                    <LayoutGrid size={15} />
                  </button>
                  <button
                    type="button"
                    className={layout === "list" ? "is-active" : ""}
                    title="详情列表视图"
                    aria-pressed={layout === "list"}
                    onClick={() => setLayout("list")}
                  >
                    <List size={15} />
                  </button>
                </div>
              </div>
            </div>

            {batchMode ? (
              <div className="library-batch-bar">
                <button
                  type="button"
                  className="library-batch-toggle"
                  onClick={toggleSelectAllShown}
                >
                  {allShownSelected ? <CheckSquare size={15} /> : <Square size={15} />}
                  <span>
                    {selectedIds.size > 0
                      ? `已选 ${selectedIds.size} 本`
                      : "点选下方书籍以批量整理"}
                  </span>
                </button>
                <div className="library-batch-actions">
                  <div className="shelf-popover-anchor">
                    <button
                      type="button"
                      className="pill-button"
                      disabled={selectedBooks.length === 0}
                      onClick={() => setBatchMoveOpen((v) => !v)}
                    >
                      <FolderInput size={14} />
                      移到合集
                    </button>
                    {batchMoveOpen ? (
                      <CollectionPopover
                        current={null}
                        collections={collectionNames}
                        onSelect={(name) => {
                          onSetManyCollection(
                            selectedBooks.map((b) => b.id),
                            name,
                          );
                          exitBatch();
                        }}
                        onClose={() => setBatchMoveOpen(false)}
                      />
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className="pill-button"
                    disabled={selectedBooks.length === 0}
                    onClick={() => {
                      onAddManyToBoard(selectedBooks);
                      exitBatch();
                    }}
                  >
                    <Plus size={14} />
                    放到画布
                  </button>
                  <button
                    type="button"
                    className="pill-button is-danger"
                    disabled={selectedBooks.length === 0}
                    onClick={() => {
                      onDeleteMany(selectedBooks);
                      exitBatch();
                    }}
                  >
                    <Trash2 size={14} />
                    删除所选
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {books.length === 0 ? (
          <div className="library-empty-state">
            <div className="library-empty-card">
              <h2>书架还是空的</h2>
              <p>
                导入你自己拥有或有权使用的电子书（EPUB、MOBI、AZW3），在这里整理藏书、继续阅读，或随时摊开到任意画布上。
              </p>
              <div className="library-empty-actions">
                <button type="button" className="primary-button" onClick={onImport}>
                  <BookPlus size={16} />
                  导入电子书
                </button>
                <button type="button" className="pill-button" onClick={onImportFolder}>
                  <FolderInput size={16} />
                  从文件夹批量导入
                </button>
              </div>
              <span className="library-empty-hint">
                也可以直接把电子书文件拖进窗口
              </span>
            </div>
          </div>
        ) : shownBooks.length === 0 ? (
          <div className="library-empty-state is-compact">
            <p>没有符合条件的书籍。</p>
            <button
              type="button"
              className="pill-button"
              onClick={() => {
                setQuery("");
                setStatus("all");
                setCollection(COLLECTION_ALL);
              }}
            >
              清空全部筛选
            </button>
          </div>
        ) : layout === "grid" ? (
          <div className="shelf-grid">
            {shownBooks.map((book) => {
              const progress = progressByBook[book.id];
              const readStatus = bookReadingStatus(progress);
              const pct = Math.max(1, Math.round((progress?.percent ?? 0) * 100));
              const hlCount = highlightCounts[book.id] ?? 0;
              const onBoard = boardBookSet.has(book.id);
              const bookBoards = boardsByBookId.get(book.id) ?? [];
              const isSelected = selectedIds.has(book.id);
              const moveOpen =
                activePopover?.bookId === book.id && activePopover.kind === "move";
              const moreOpen =
                activePopover?.bookId === book.id && activePopover.kind === "more";
              const boardsOpen =
                activePopover?.bookId === book.id && activePopover.kind === "boards";

              return (
                <article
                  key={book.id}
                  className={`shelf-card ${isSelected ? "is-selected" : ""} ${
                    moveOpen || moreOpen || boardsOpen ? "has-popover" : ""
                  }`}
                >
                  <div className="shelf-card-stage">
                    <button
                      type="button"
                      className="library-open shelf-card-cover-btn"
                      onClick={() => {
                        if (batchMode) toggleSelect(book.id);
                        else onRead(book);
                      }}
                      title={
                        batchMode
                          ? `选中《${book.title}》`
                          : `全屏阅读《${book.title}》`
                      }
                    >
                      <BookCover book={book} size="card" />
                      {readStatus === "reading" ? (
                        <div className="shelf-card-bar" aria-hidden>
                          <span style={{ width: `${pct}%` }} />
                        </div>
                      ) : null}
                    </button>

                    {batchMode ? (
                      <button
                        type="button"
                        className={`shelf-select-badge ${isSelected ? "is-checked" : ""}`}
                        aria-label={isSelected ? "取消选中" : "选中"}
                        onClick={() => toggleSelect(book.id)}
                      >
                        {isSelected ? <Check size={13} strokeWidth={2.6} /> : null}
                      </button>
                    ) : (
                      <>
                        {bookBoards.length > 0 ? (
                          <button
                            type="button"
                            className="shelf-badge-board"
                            title={
                              bookBoards.length === 1
                                ? `跳转到画布「${bookBoards[0]?.name}」`
                                : `出现在 ${bookBoards.length} 块画布中，点击选择跳转`
                            }
                            onClick={(event) => {
                              event.stopPropagation();
                              if (bookBoards.length === 1 && bookBoards[0]) {
                                onJumpToBoard(bookBoards[0].id, book);
                              } else {
                                setActivePopover(
                                  boardsOpen ? null : { bookId: book.id, kind: "boards" },
                                );
                              }
                            }}
                          >
                            {bookBoards.length === 1
                              ? onBoard
                                ? "在画布"
                                : bookBoards[0]?.name
                              : `${bookBoards.length} 画布`}
                          </button>
                        ) : null}
                        {readStatus === "finished" ? (
                          <span className="shelf-badge-done">已读</span>
                        ) : null}
                        <div className="shelf-card-hoverbar">
                          <button
                            type="button"
                            className="shelf-hover-primary"
                            onClick={(event) => {
                              event.stopPropagation();
                              onAddToBoard(book);
                            }}
                            title={
                              onBoard
                                ? `定位到画布「${activeBoardName}」`
                                : `放到画布「${activeBoardName}」`
                            }
                          >
                            <Plus size={13} />
                            {onBoard ? "定位" : "放画布"}
                          </button>
                          <button
                            type="button"
                            className="shelf-hover-icon"
                            title="移到合集"
                            aria-label="移到合集"
                            onClick={(event) => {
                              event.stopPropagation();
                              setActivePopover(
                                moveOpen ? null : { bookId: book.id, kind: "move" },
                              );
                            }}
                          >
                            <FolderInput size={13} />
                          </button>
                          <button
                            type="button"
                            className="shelf-hover-icon"
                            title="更多操作"
                            aria-label="更多操作"
                            onClick={(event) => {
                              event.stopPropagation();
                              setActivePopover(
                                moreOpen ? null : { bookId: book.id, kind: "more" },
                              );
                            }}
                          >
                            <MoreHorizontal size={14} />
                          </button>
                        </div>
                      </>
                    )}

                    {moveOpen ? (
                      <CollectionPopover
                        current={book.collection}
                        collections={collectionNames}
                        onSelect={(name) => onSetCollection(book.id, name)}
                        onClose={() => setActivePopover(null)}
                      />
                    ) : null}

                    {boardsOpen ? (
                      <div
                        className="shelf-boards-menu"
                        ref={moreMenuRef}
                        role="menu"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <div className="shelf-popover-head">所在画布</div>
                        {bookBoards.map((b) => (
                          <button
                            key={b.id}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setActivePopover(null);
                              onJumpToBoard(b.id, book);
                            }}
                          >
                            <LayoutGrid size={13} />
                            <span>{b.name}</span>
                            {b.id === activeBoardId ? (
                              <span className="shelf-board-cur">当前</span>
                            ) : null}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {moreOpen ? (
                      <div
                        className="shelf-more-menu"
                        ref={moreMenuRef}
                        role="menu"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setActivePopover(null);
                            onRead(book);
                          }}
                        >
                          <BookOpen size={14} />
                          全屏阅读
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setActivePopover(null);
                            onAddToBoard(book);
                          }}
                        >
                          <Plus size={14} />
                          {onBoard ? "在画布定位" : "放到当前画布"}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setActivePopover(null);
                            onEditBook(book);
                          }}
                        >
                          <Pencil size={14} />
                          编辑书名与封面…
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setActivePopover({ bookId: book.id, kind: "move" });
                          }}
                        >
                          <FolderInput size={14} />
                          移到合集…
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setActivePopover(null);
                            emitBookdesk("bookdesk:export-book", { bookId: book.id });
                          }}
                        >
                          <FileOutput size={14} />
                          导出公开页
                        </button>
                        <div className="shelf-more-sep" />
                        <button
                          type="button"
                          role="menuitem"
                          className="is-danger"
                          onClick={() => {
                            setActivePopover(null);
                            onDelete(book);
                          }}
                        >
                          <Trash2 size={14} />
                          从书架删除
                        </button>
                      </div>
                    ) : null}
                  </div>

                  <div className="shelf-card-meta">
                    <button
                      type="button"
                      className="shelf-card-title"
                      title={book.title}
                      onClick={() => {
                        if (batchMode) toggleSelect(book.id);
                        else onRead(book);
                      }}
                    >
                      {book.title}
                    </button>
                    <div className="shelf-card-author" title={book.author || "未知作者"}>
                      {book.author || "未知作者"}
                    </div>
                    <div className="shelf-card-foot">
                      <span
                        className={`shelf-meta-status is-${readStatus}`}
                      >
                        {formatProgressLabel(book.id)}
                      </span>
                      {hlCount > 0 ? (
                        <span className="shelf-meta-hl" title={`${hlCount} 条划线`}>
                          <Highlighter size={11} />
                          {hlCount}
                        </span>
                      ) : null}
                      {collection === COLLECTION_ALL && book.collection?.trim() ? (
                        <span className="shelf-meta-col" title={book.collection}>
                          {book.collection}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="shelf-list">
            {shownBooks.map((book) => {
              const progress = progressByBook[book.id];
              const readStatus = bookReadingStatus(progress);
              const pct =
                readStatus === "finished"
                  ? 100
                  : readStatus === "reading"
                    ? Math.max(1, Math.round((progress?.percent ?? 0) * 100))
                    : 0;
              const hlCount = highlightCounts[book.id] ?? 0;
              const onBoard = boardBookSet.has(book.id);
              const bookBoards = boardsByBookId.get(book.id) ?? [];
              const isSelected = selectedIds.has(book.id);
              const moveOpen =
                activePopover?.bookId === book.id && activePopover.kind === "move";
              const boardsOpen =
                activePopover?.bookId === book.id && activePopover.kind === "boards";

              return (
                <div
                  key={book.id}
                  className={`shelf-list-row ${isSelected ? "is-selected" : ""} ${
                    moveOpen || boardsOpen ? "has-popover" : ""
                  }`}
                >
                  {batchMode ? (
                    <button
                      type="button"
                      className={`shelf-list-check ${isSelected ? "is-checked" : ""}`}
                      aria-label={isSelected ? "取消选中" : "选中"}
                      onClick={() => toggleSelect(book.id)}
                    >
                      {isSelected ? <Check size={13} strokeWidth={2.5} /> : null}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="library-open shelf-list-main"
                    onClick={() => {
                      if (batchMode) toggleSelect(book.id);
                      else onRead(book);
                    }}
                    title={`全屏阅读《${book.title}》`}
                  >
                    <BookCover book={book} size="list" />
                    <div className="shelf-list-text">
                      <span className="shelf-list-title">
                        {book.title}
                        {bookBoards.length > 0 ? (
                          <span className="shelf-list-pill">
                            {bookBoards.length === 1
                              ? onBoard
                                ? "在画布"
                                : bookBoards[0]?.name
                              : `${bookBoards.length} 块画布`}
                          </span>
                        ) : null}
                        {book.collection?.trim() ? (
                          <span className="shelf-list-col">{book.collection}</span>
                        ) : null}
                      </span>
                      <span className="shelf-list-sub">
                        {book.author || "未知作者"}
                        {progress?.chapter ? ` · ${progress.chapter}` : ""}
                      </span>
                    </div>
                  </button>

                  <div className="shelf-list-stats">
                    <div className="shelf-list-progress">
                      <div className="shelf-list-track">
                        <span style={{ width: `${pct}%` }} />
                      </div>
                      <span className={`shelf-meta-status is-${readStatus}`}>
                        {formatProgressLabel(book.id)}
                      </span>
                    </div>
                    <span className="shelf-list-hl">
                      {hlCount > 0 ? (
                        <>
                          <Highlighter size={12} /> {hlCount}
                        </>
                      ) : (
                        "—"
                      )}
                    </span>
                  </div>

                  {batchMode ? null : (
                    <div className="shelf-list-actions">
                      <button
                        type="button"
                        className="shelf-list-action"
                        title="全屏阅读"
                        aria-label="全屏阅读"
                        onClick={() => onRead(book)}
                      >
                        <BookOpen size={15} />
                      </button>
                      <button
                        type="button"
                        className="shelf-list-action"
                        title={onBoard ? "在画布定位" : "放到当前画布"}
                        aria-label={onBoard ? "在画布定位" : "放到当前画布"}
                        onClick={() => onAddToBoard(book)}
                      >
                        <Plus size={15} />
                      </button>
                      <button
                        type="button"
                        className="shelf-list-action"
                        title="编辑书名与封面"
                        aria-label="编辑书名与封面"
                        onClick={() => onEditBook(book)}
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        type="button"
                        className="shelf-list-action"
                        title="移到合集"
                        aria-label="移到合集"
                        onClick={() =>
                          setActivePopover(moveOpen ? null : { bookId: book.id, kind: "move" })
                        }
                      >
                        <FolderInput size={15} />
                      </button>
                      <button
                        type="button"
                        className="shelf-list-action"
                        title="导出公开页"
                        aria-label="导出公开页"
                        onClick={() => emitBookdesk("bookdesk:export-book", { bookId: book.id })}
                      >
                        <FileOutput size={15} />
                      </button>
                      <button
                        type="button"
                        className="shelf-list-action is-danger"
                        title="从书架删除"
                        aria-label="从书架删除"
                        onClick={() => onDelete(book)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  )}

                  {moveOpen ? (
                    <CollectionPopover
                      current={book.collection}
                      collections={collectionNames}
                      onSelect={(name) => onSetCollection(book.id, name)}
                      onClose={() => setActivePopover(null)}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        <footer className="library-view-foot">
          只导入你购买的、有权使用的、公版的，或自己制作的电子书。带 DRM 的书无法导入。
        </footer>
      </div>
    </section>
  );
});

export default LibraryView;
