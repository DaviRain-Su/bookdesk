import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  Highlighter,
  MessageSquareQuote,
  Search,
  Share2,
  SquarePlus,
  Trash2,
  X,
} from "lucide-react";
import { Notes } from "../mygo";
import { emitBookdesk, onBookdesk } from "../lib/events";
import { filterHighlights, formatExcerptsMarkdown } from "../lib/excerptsFilter";
import { errorText } from "../lib/format";
import type { Highlight } from "../types";
import type { LibraryBook } from "../lib/library";
import { HIGHLIGHT_COLORS, highlightFill } from "./reader/highlightColors";

interface Props {
  open: boolean;
  books: LibraryBook[];
  onClose: () => void;
  onOpenHighlight: (highlight: Highlight) => void;
  onSendToBoard?: (highlight: Highlight, bookTitle: string) => void;
}

export default function ExcerptsPanel({
  open,
  books,
  onClose,
  onOpenHighlight,
  onSendToBoard,
}: Props) {
  const [items, setItems] = useState<Highlight[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [bookFilter, setBookFilter] = useState("all");
  const [colorFilter, setColorFilter] = useState("all");
  const [copied, setCopied] = useState(false);
  // 只看写过想法的划线：找某条评论时不用在几百条里滚。
  const [onlyCommented, setOnlyCommented] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    (async () => {
      try {
        const list = await Notes.listHighlights(null);
        if (!cancelled) setItems(list);
      } catch (err) {
        if (!cancelled) setError(`读取摘录失败：${errorText(err)}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  // 书页上保存或删除了评论，摘录列表跟着刷新。
  useEffect(() => {
    return onBookdesk("bookdesk:highlight-comment-changed", (detail) => {
      if (!detail?.id) return;
      setItems((list) =>
        list.map((item) =>
          item.id === detail.id ? { ...item, comment: detail.comment ?? null } : item,
        ),
      );
    });
  }, []);

  const remove = async (item: Highlight) => {
    try {
      await Notes.deleteHighlight(item.id);
      setItems((list) => list.filter((x) => x.id !== item.id));
      emitBookdesk("bookdesk:highlight-deleted", { id: item.id });
      emitBookdesk("bookdesk:highlights-changed");
    } catch (err) {
      setError(`删除摘录失败：${errorText(err)}`);
    }
  };

  const bookById = useMemo(
    () => new Map(books.map((book) => [book.id, book])),
    [books],
  );

  const bookOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      counts.set(item.bookId, (counts.get(item.bookId) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([bookId, count]) => ({
        bookId,
        title: bookById.get(bookId)?.title ?? "未知书籍",
        count,
      }))
      .sort((a, b) => a.title.localeCompare(b.title, "zh-Hans-CN"));
  }, [items, bookById]);

  useEffect(() => {
    if (bookFilter !== "all" && !bookOptions.some((opt) => opt.bookId === bookFilter)) {
      setBookFilter("all");
    }
  }, [bookFilter, bookOptions]);

  const shownItems = useMemo(
    () =>
      filterHighlights(items, bookById, {
        query,
        bookId: bookFilter,
        color: colorFilter,
        onlyCommented,
      }),
    [items, bookById, query, bookFilter, colorFilter, onlyCommented],
  );

  const hasFilters =
    query.trim() !== "" || bookFilter !== "all" || colorFilter !== "all" || onlyCommented;

  const copyMarkdown = async () => {
    if (shownItems.length === 0) return;
    const md = formatExcerptsMarkdown(shownItems, bookById);
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      emitBookdesk("bookdesk:toast", {
        message: `已复制 ${shownItems.length} 条摘录（Markdown）`,
      });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      emitBookdesk("bookdesk:toast", {
        message: "复制失败，请检查剪贴板权限",
        kind: "error",
      });
    }
  };

  const sendToBoard = (item: Highlight, title: string) => {
    if (onSendToBoard) {
      onSendToBoard(item, title);
      return;
    }
    const source = item.location.pageLabel ? `${title} · ${item.location.pageLabel}` : title;
    emitBookdesk("bookdesk:add-quote-card", {
      bookId: item.bookId,
      bookTitle: title,
      quote: item.text,
      source,
      location: item.location,
      body: item.comment ?? undefined,
    });
    emitBookdesk("bookdesk:toast", { message: "摘录卡已放到当前画布" });
  };

  const groups = useMemo(() => {
    const byBook = new Map<string, { bookId: string; title: string; items: Highlight[] }>();
    for (const item of shownItems) {
      let group = byBook.get(item.bookId);
      if (!group) {
        group = {
          bookId: item.bookId,
          title: bookById.get(item.bookId)?.title ?? "未知书籍",
          items: [],
        };
        byBook.set(item.bookId, group);
      }
      group.items.push(item);
    }
    return Array.from(byBook.values());
  }, [shownItems, bookById]);

  return (
    <>
      <div
        className={`drawer-backdrop ${open ? "is-open" : ""}`}
        onClick={onClose}
        aria-hidden
      />
      <aside
        className={`drawer excerpts-drawer ${open ? "is-open" : ""}`}
        aria-hidden={!open}
        inert={!open}
      >
        <header className="drawer-head">
          <div>
            <h2>摘录</h2>
            <span className="drawer-sub">
              {shownItems.length} 条划线
              {groups.length > 0 ? `，来自 ${groups.length} 本书` : ""}
            </span>
          </div>
          <div className="drawer-actions">
            <button
              className="icon-button"
              onClick={() => void copyMarkdown()}
              title="复制当前摘录为 Markdown"
              aria-label="复制当前摘录为 Markdown"
              disabled={shownItems.length === 0}
            >
              {copied ? <Check size={15} /> : <Copy size={15} />}
            </button>
            <button
              className={`icon-button ${onlyCommented ? "is-active" : ""}`}
              onClick={() => setOnlyCommented((v) => !v)}
              title={onlyCommented ? "显示全部划线" : "只看有想法的划线"}
              disabled={items.every((item) => !item.comment)}
            >
              <MessageSquareQuote size={16} />
            </button>
            <button className="icon-button" onClick={onClose} title="关闭">
              <X size={17} />
            </button>
          </div>
        </header>

        {items.length > 0 ? (
          <div className="excerpts-filter-bar">
            <div className="excerpts-search-wrap">
              <Search size={13} className="excerpts-search-icon" />
              <input
                className="excerpts-search-input"
                type="search"
                value={query}
                placeholder="搜划线、想法或章节…"
                onChange={(event) => setQuery(event.target.value)}
              />
              {query ? (
                <button
                  type="button"
                  className="excerpts-search-clear"
                  title="清空搜索"
                  onClick={() => setQuery("")}
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>
            <div className="excerpts-filter-row">
              {bookOptions.length > 1 ? (
                <select
                  className="excerpts-book-select"
                  aria-label="按书籍筛选"
                  value={bookFilter}
                  onChange={(event) => setBookFilter(event.target.value)}
                >
                  <option value="all">全部书籍 ({items.length})</option>
                  {bookOptions.map((opt) => (
                    <option key={opt.bookId} value={opt.bookId}>
                      {opt.title} ({opt.count})
                    </option>
                  ))}
                </select>
              ) : (
                <span className="excerpts-filter-hint">按颜色</span>
              )}
              <div className="excerpts-color-dots" role="group" aria-label="按划线颜色筛选">
                <button
                  type="button"
                  className={`excerpts-color-all ${colorFilter === "all" ? "is-active" : ""}`}
                  onClick={() => setColorFilter("all")}
                  title="全部颜色"
                >
                  全部
                </button>
                {HIGHLIGHT_COLORS.map((def) => (
                  <button
                    key={def.id}
                    type="button"
                    className={`excerpts-color-dot ${colorFilter === def.id ? "is-active" : ""}`}
                    style={{ backgroundColor: def.fill }}
                    title={`只看${def.label}划线`}
                    aria-label={`只看${def.label}划线`}
                    aria-pressed={colorFilter === def.id}
                    onClick={() =>
                      setColorFilter((prev) => (prev === def.id ? "all" : def.id))
                    }
                  />
                ))}
              </div>
            </div>
          </div>
        ) : null}

        <div className="drawer-body">
          {loading ? <p className="settings-hint">正在读取摘录…</p> : null}
          {error ? <div className="settings-notice is-error">{error}</div> : null}
          {!loading && !error && shownItems.length === 0 ? (
            <div className="drawer-empty">
              {hasFilters && items.length > 0 ? (
                <>
                  <p>没有符合条件的划线。</p>
                  <button
                    type="button"
                    className="pill-button"
                    onClick={() => {
                      setQuery("");
                      setBookFilter("all");
                      setColorFilter("all");
                      setOnlyCommented(false);
                    }}
                  >
                    清空筛选
                  </button>
                </>
              ) : (
                <>
                  <p>还没有摘录。</p>
                  <p className="drawer-empty-hint">
                    在书里划选文字，点「划线」，就会出现在这里。点击一条摘录可以跳回书里的位置。
                  </p>
                </>
              )}
            </div>
          ) : null}
          {groups.map((group) => {
            const book = bookById.get(group.bookId);
            return (
            <section key={group.bookId} className="excerpt-group">
              <div className="excerpt-book-row">
                <h3 className="excerpt-book">{group.title}</h3>
                <button
                  className="excerpt-export"
                  title="导出这本书的公开页"
                  onClick={() => emitBookdesk("bookdesk:export-book", { bookId: group.bookId })}
                >
                  导出
                </button>
              </div>
              {group.items.map((item) => {
                return (
                  <div key={item.id} className="excerpt-item">
                    <button
                      className="excerpt-row"
                      style={{ borderLeftColor: highlightFill(item.color) }}
                      onClick={() => onOpenHighlight(item)}
                      title="跳到书里的位置"
                    >
                      <span className="excerpt-text">{item.text}</span>
                      {item.comment ? (
                        <span className="excerpt-comment">
                          <MessageSquareQuote size={11} />
                          {item.comment}
                        </span>
                      ) : null}
                      <span className="excerpt-meta">
                        {item.location.pageLabel ? <span>{item.location.pageLabel}</span> : null}
                        <Highlighter size={12} />
                      </span>
                    </button>
                    <button
                      className="excerpt-to-board"
                      title="放到当前画布"
                      aria-label="放到当前画布"
                      onClick={() => sendToBoard(item, group.title)}
                    >
                      <SquarePlus size={13} />
                    </button>
                    <button
                      className="excerpt-share"
                      title="做成图片分享"
                      onClick={() =>
                        emitBookdesk("bookdesk:share-card", {
                          bookId: item.bookId,
                          bookTitle: book?.title,
                          author: book?.author,
                          chapter: item.location.pageLabel,
                          quote: item.text,
                          color: item.color,
                        })
                      }
                    >
                      <Share2 size={13} />
                    </button>
                    <button
                      className="excerpt-delete"
                      title="删除这条摘录"
                      onClick={() => void remove(item)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </section>
            );
          })}
        </div>
      </aside>
    </>
  );
}
