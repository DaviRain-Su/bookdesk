import { useEffect, useMemo, useState } from "react";
import { BookOpen, BookPlus, FileOutput, FolderInput, Plus, Trash2, X } from "lucide-react";
import { Reading, type BookProgress } from "../mygo";
import { emitBookdesk, onBookdesk } from "../lib/events";
import {
  bookReadingStatus,
  filterAndSortBooks,
  type LibrarySort,
  type LibraryStatusFilter,
} from "../lib/libraryFilter";

import { coverSrc, type LibraryBook } from "../lib/library";
export { coverSrc, type LibraryBook } from "../lib/library";

interface Props {
  open: boolean;
  books: LibraryBook[];
  progressByBook?: Record<string, BookProgress>;
  onClose: () => void;
  onAdd: (book: LibraryBook) => void;
  onRead: (book: LibraryBook) => void;
  onImport: () => void;
  onImportFolder: () => void;
  onDelete: (book: LibraryBook) => void;
}

const STATUS_OPTIONS: { id: LibraryStatusFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "reading", label: "在读" },
  { id: "unread", label: "未读" },
  { id: "finished", label: "已读" },
];

export default function LibraryDrawer({
  open,
  books,
  progressByBook,
  onClose,
  onAdd,
  onRead,
  onImport,
  onImportFolder,
  onDelete,
}: Props) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<LibraryStatusFilter>("all");
  const [sort, setSort] = useState<LibrarySort>("recent");
  const [loadedProgress, setLoadedProgress] = useState<Record<string, BookProgress>>({});

  useEffect(() => {
    if (!open || progressByBook) return;
    let cancelled = false;
    void Promise.resolve()
      .then(() => Reading.listProgress())
      .then((list) => {
        if (cancelled || !Array.isArray(list)) return;
        const next: Record<string, BookProgress> = {};
        for (const p of list) next[p.bookId] = p;
        setLoadedProgress(next);
      })
      .catch(() => {});
    const offProgress = onBookdesk("bookdesk:book-progress", (detail) => {
      if (!detail?.bookId || !detail.cfi) return;
      const bookId = detail.bookId;
      setLoadedProgress((prev) => ({
        ...prev,
        [bookId]: {
          bookId,
          cfi: detail.cfi,
          spineIndex: detail.spineIndex ?? 0,
          percent: detail.percent ?? 0,
          chapter: detail.chapter ?? "",
          updatedAt: Date.now(),
        },
      }));
    });
    return () => {
      cancelled = true;
      offProgress();
    };
  }, [open, books, progressByBook]);

  const effectiveProgress = progressByBook ?? loadedProgress;

  const shownBooks = useMemo(
    () => filterAndSortBooks(books, effectiveProgress, { query, sort, status }),
    [books, effectiveProgress, query, sort, status],
  );

  return (
    <>
      <div
        className={`drawer-backdrop ${open ? "is-open" : ""}`}
        onClick={onClose}
        aria-hidden
      />
      <aside className={`drawer ${open ? "is-open" : ""}`} aria-hidden={!open} inert={!open}>
        <header className="drawer-head">
          <div>
            <h2>书架</h2>
            <span className="drawer-sub">
              {shownBooks.length === books.length
                ? `${books.length} 本书`
                : `显示 ${shownBooks.length} / ${books.length} 本`}
            </span>
          </div>
          <div className="drawer-actions">
            <button className="pill-button" onClick={onImportFolder} title="从文件夹批量导入电子书">
              <FolderInput size={15} />
              文件夹
            </button>
            <button className="pill-button" onClick={onImport}>
              <BookPlus size={15} />
              导入电子书
            </button>
            <button className="icon-button" onClick={onClose} title="关闭">
              <X size={17} />
            </button>
          </div>
        </header>

        {books.length > 0 ? (
          <div className="library-filter-bar">
            <input
              className="library-search"
              type="search"
              placeholder="按书名或作者筛选…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="library-filter-row">
              <div className="library-pills" role="group" aria-label="阅读状态筛选">
                {STATUS_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`library-pill ${status === opt.id ? "is-active" : ""}`}
                    onClick={() => setStatus(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <select
                className="library-sort"
                aria-label="书架排序"
                value={sort}
                onChange={(event) => setSort(event.target.value as LibrarySort)}
              >
                <option value="recent">最近阅读</option>
                <option value="imported">导入时间</option>
                <option value="title">书名</option>
              </select>
            </div>
          </div>
        ) : null}

        <div className="drawer-body">
          {books.length === 0 ? (
            <div className="drawer-empty">
              <p>书架还是空的。</p>
              <p className="drawer-empty-hint">导入你自己拥有或有权使用的电子书（EPUB、MOBI、AZW3）。</p>
              <button className="primary-button" onClick={onImport}>
                <BookPlus size={16} />
                导入电子书
              </button>
            </div>
          ) : shownBooks.length === 0 ? (
            <div className="drawer-empty">
              <p>没有符合条件的书籍。</p>
              <button
                className="text-button"
                onClick={() => {
                  setQuery("");
                  setStatus("all");
                }}
              >
                清空筛选
              </button>
            </div>
          ) : (
            shownBooks.map((book) => {
              const src = coverSrc(book);
              const progress = effectiveProgress[book.id];
              const readStatus = bookReadingStatus(progress);
              const statusTag =
                readStatus === "finished"
                  ? "已读"
                  : readStatus === "reading"
                    ? `${Math.max(1, Math.round((progress?.percent ?? 0) * 100))}%`
                    : null;
              return (
                <div key={book.id} className="library-item">
                  <button
                    className="library-open"
                    onClick={() => onRead(book)}
                    title={`全屏阅读《${book.title}》`}
                  >
                    <div className="library-cover">
                      {src ? (
                        <img src={src} alt="" draggable={false} />
                      ) : (
                        <span className="library-cover-fallback">{book.title.slice(0, 1)}</span>
                      )}
                    </div>
                    <div className="library-meta">
                      <span className="library-title">{book.title}</span>
                      <span className="library-author">
                        {book.author || "未知作者"}
                        {statusTag ? <span className="library-progress-tag">· {statusTag}</span> : null}
                      </span>
                    </div>
                  </button>
                  <div className="library-actions">
                    <button
                      className="library-action"
                      title="全屏阅读"
                      aria-label="全屏阅读"
                      onClick={() => onRead(book)}
                    >
                      <BookOpen size={15} />
                    </button>
                    <button
                      className="library-action"
                      title="放到当前画布"
                      aria-label="放到当前画布"
                      onClick={() => onAdd(book)}
                    >
                      <Plus size={15} />
                    </button>
                    <button
                      className="library-action"
                      title="导出公开页"
                      aria-label="导出公开页"
                      onClick={() => emitBookdesk("bookdesk:export-book", { bookId: book.id })}
                    >
                      <FileOutput size={15} />
                    </button>
                    <button
                      className="library-action"
                      title="从书架删除"
                      aria-label="从书架删除"
                      onClick={() => onDelete(book)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <footer className="drawer-foot">
          只导入你购买的、有权使用的、公版的，或自己制作的电子书。带 DRM 的书无法导入。
        </footer>
      </aside>
    </>
  );
}
