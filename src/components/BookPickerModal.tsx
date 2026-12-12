import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  BookPlus,
  Library,
  Search,
  X,
} from "lucide-react";
import type { BookProgress } from "../mygo";
import { coverSrc, fallbackCoverTone, type LibraryBook } from "../lib/library";
import { bookReadingStatus, filterAndSortBooks } from "../lib/libraryFilter";

interface Props {
  open: boolean;
  mode: "desk" | "reader";
  books: LibraryBook[];
  progressByBook: Record<string, BookProgress>;
  boardBookIds: string[];
  currentReaderBookId?: string | null;
  onClose: () => void;
  onAddToBoard: (book: LibraryBook) => void;
  onRead: (book: LibraryBook) => void;
  onOpenFullLibrary: () => void;
  onImport: () => void;
}

type QuickFilter = "all" | "reading" | "not-on-board";

const BookPickerModal = memo(function BookPickerModal({
  open,
  mode,
  books,
  progressByBook,
  boardBookIds,
  currentReaderBookId,
  onClose,
  onAddToBoard,
  onRead,
  onOpenFullLibrary,
  onImport,
}: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<QuickFilter>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const boardBookSet = useMemo(() => new Set(boardBookIds), [boardBookIds]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setFilter("all");
    setActiveIndex(0);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus({ preventScroll: true });
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  const candidates = useMemo(() => {
    const base = filterAndSortBooks(books, progressByBook, {
      query,
      sort: "recent",
      status: filter === "reading" ? "reading" : "all",
    });
    if (filter === "not-on-board" && mode === "desk") {
      return base.filter((book) => !boardBookSet.has(book.id));
    }
    return base;
  }, [books, progressByBook, query, filter, mode, boardBookSet]);

  useEffect(() => {
    if (activeIndex >= candidates.length) {
      setActiveIndex(Math.max(0, candidates.length - 1));
    }
  }, [activeIndex, candidates.length]);

  const commitPrimary = (book: LibraryBook) => {
    if (mode === "reader") {
      onRead(book);
    } else {
      onAddToBoard(book);
    }
    onClose();
  };

  if (!open) return null;

  return (
    <div
      className="book-picker-layer"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="book-picker-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={mode === "reader" ? "切换书籍" : "快速选书放到画布"}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActiveIndex((i) =>
              candidates.length === 0 ? 0 : (i + 1) % candidates.length,
            );
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex((i) =>
              candidates.length === 0
                ? 0
                : (i - 1 + candidates.length) % candidates.length,
            );
          } else if (event.key === "Enter" && candidates[activeIndex]) {
            event.preventDefault();
            commitPrimary(candidates[activeIndex]);
          }
        }}
      >
        <div className="book-picker-search-row">
          <Search size={16} className="book-picker-search-icon" />
          <input
            ref={inputRef}
            className="book-picker-input"
            type="search"
            value={query}
            placeholder={
              mode === "reader"
                ? "搜索书名、作者或合集，回车切换阅读…"
                : "搜索书名、作者或合集，回车放到当前画布…"
            }
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
          />
          <kbd className="book-picker-kbd">Esc</kbd>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            title="关闭"
          >
            <X size={16} />
          </button>
        </div>

        {books.length > 0 ? (
          <div className="book-picker-filters">
            <div className="library-status-group">
              <button
                type="button"
                className={`library-status-pill ${filter === "all" ? "is-active" : ""}`}
                onClick={() => setFilter("all")}
              >
                全部 ({books.length})
              </button>
              <button
                type="button"
                className={`library-status-pill ${filter === "reading" ? "is-active" : ""}`}
                onClick={() => setFilter("reading")}
              >
                在读
              </button>
              {mode === "desk" ? (
                <button
                  type="button"
                  className={`library-status-pill ${
                    filter === "not-on-board" ? "is-active" : ""
                  }`}
                  onClick={() => setFilter("not-on-board")}
                >
                  尚未放入画布
                </button>
              ) : null}
            </div>
            <span className="book-picker-hint">↑↓ 选择 · ↩ {mode === "reader" ? "阅读" : "放画布"}</span>
          </div>
        ) : null}

        <div className="book-picker-body">
          {books.length === 0 ? (
            <div className="book-picker-empty">
              <p>书架还没有书。</p>
              <button
                type="button"
                className="primary-button"
                onClick={() => {
                  onClose();
                  onImport();
                }}
              >
                <BookPlus size={15} />
                导入电子书
              </button>
            </div>
          ) : candidates.length === 0 ? (
            <div className="book-picker-empty">
              <p>没有匹配的书籍。</p>
            </div>
          ) : (
            <div className="book-picker-grid">
              {candidates.map((book, idx) => {
                const src = coverSrc(book);
                const tone = fallbackCoverTone(book.title);
                const progress = progressByBook[book.id];
                const readStatus = bookReadingStatus(progress);
                const pct =
                  readStatus === "finished"
                    ? "已读"
                    : readStatus === "reading"
                      ? `${Math.max(1, Math.round((progress?.percent ?? 0) * 100))}%`
                      : null;
                const onBoard = boardBookSet.has(book.id);
                const isCurrent = mode === "reader" && currentReaderBookId === book.id;

                return (
                  <div
                    key={book.id}
                    className={`book-picker-item ${idx === activeIndex ? "is-active" : ""}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                  >
                    <button
                      type="button"
                      className="book-picker-main"
                      onClick={() => commitPrimary(book)}
                    >
                      <span
                        className="book-picker-cover"
                        style={
                          src
                            ? undefined
                            : {
                                backgroundColor: tone.bg,
                                borderColor: tone.border,
                                color: tone.ink,
                              }
                        }
                      >
                        {src ? (
                          <img src={src} alt="" draggable={false} />
                        ) : (
                          <span>{book.title.slice(0, 4)}</span>
                        )}
                      </span>
                      <span className="book-picker-meta">
                        <span className="book-picker-title">
                          {book.title}
                          {isCurrent ? (
                            <span className="book-picker-tag">当前</span>
                          ) : mode === "desk" && onBoard ? (
                            <span className="book-picker-tag">在画布</span>
                          ) : null}
                        </span>
                        <span className="book-picker-sub">
                          {book.author || "未知作者"}
                          {pct ? ` · ${pct}` : ""}
                          {book.collection?.trim() ? ` · ${book.collection}` : ""}
                        </span>
                      </span>
                    </button>
                    {mode === "desk" ? (
                      <button
                        type="button"
                        className="book-picker-read"
                        title="直接全屏阅读"
                        aria-label="直接全屏阅读"
                        onClick={() => {
                          onRead(book);
                          onClose();
                        }}
                      >
                        <BookOpen size={14} />
                      </button>
                    ) : (
                      <span className="book-picker-go" aria-hidden>
                        <BookOpen size={14} />
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <footer className="book-picker-foot">
          <button
            type="button"
            className="book-picker-foot-link"
            onClick={() => {
              onClose();
              onOpenFullLibrary();
            }}
          >
            <Library size={14} />
            前往完整书架管理
            <ArrowUpRight size={13} />
          </button>
          <button
            type="button"
            className="book-picker-foot-link"
            onClick={() => {
              onClose();
              onImport();
            }}
          >
            <BookPlus size={14} />
            导入新书
          </button>
        </footer>
      </div>
    </div>
  );
});

export default BookPickerModal;
