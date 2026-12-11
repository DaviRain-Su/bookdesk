import { useEffect, useMemo, useState } from "react";
import { Highlighter, MessageSquareQuote, Share2, Trash2, X } from "lucide-react";
import { Notes } from "../mygo";
import { emitBookdesk, onBookdesk } from "../lib/events";
import { errorText } from "../lib/format";
import type { Highlight } from "../types";
import type { LibraryBook } from "../lib/library";

interface Props {
  open: boolean;
  books: LibraryBook[];
  onClose: () => void;
  onOpenHighlight: (highlight: Highlight) => void;
}

export default function ExcerptsPanel({ open, books, onClose, onOpenHighlight }: Props) {
  const [items, setItems] = useState<Highlight[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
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

  const shownItems = useMemo(
    () => (onlyCommented ? items.filter((item) => item.comment) : items),
    [items, onlyCommented],
  );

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

        <div className="drawer-body">
          {loading ? <p className="settings-hint">正在读取摘录…</p> : null}
          {error ? <div className="settings-notice is-error">{error}</div> : null}
          {!loading && !error && shownItems.length === 0 ? (
            <div className="drawer-empty">
              {onlyCommented && items.length > 0 ? (
                <>
                  <p>还没有写过想法的划线。</p>
                  <p className="drawer-empty-hint">在书里点划线，写一条评论，就会出现在这里。</p>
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
