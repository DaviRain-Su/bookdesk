import { memo, useEffect, useState } from "react";
import { ImagePlus, RotateCcw, X } from "lucide-react";
import { Library } from "../mygo";
import { errorText } from "../lib/format";
import { coverSrc, fallbackCoverTone, type LibraryBook } from "../lib/library";

interface Props {
  book: LibraryBook | null;
  collections: string[];
  onClose: () => void;
  onUpdated: (book: LibraryBook) => void;
  onNotice: (message: string, kind?: "info" | "error") => void;
}

const BookEditDialog = memo(function BookEditDialog({
  book,
  collections,
  onClose,
  onUpdated,
  onNotice,
}: Props) {
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [collection, setCollection] = useState("");
  const [coverRelPath, setCoverRelPath] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [coverBusy, setCoverBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!book) return;
    setTitle(book.title);
    setAuthor(book.author ?? "");
    setCollection(book.collection ?? "");
    setCoverRelPath(book.coverRelPath);
    setError("");
  }, [book]);

  useEffect(() => {
    if (!book) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [book, onClose]);

  if (!book) return null;

  const previewBook: LibraryBook = {
    ...book,
    title: title.trim() || book.title,
    author: author.trim() || null,
    coverRelPath,
  };
  const src = coverSrc(previewBook);
  const tone = fallbackCoverTone(previewBook.title);

  const pickCover = async () => {
    if (coverBusy) return;
    setCoverBusy(true);
    setError("");
    try {
      const updated = await Library.pickAndSetCover(book.id);
      if (!updated) return;
      setCoverRelPath(updated.coverRelPath);
      onUpdated({
        id: updated.id,
        title: updated.title,
        author: updated.author,
        coverRelPath: updated.coverRelPath,
        collection: updated.collection,
        importedAt: updated.importedAt,
      });
      onNotice("已更新封面");
    } catch (err) {
      setError(`更换封面失败：${errorText(err)}`);
    } finally {
      setCoverBusy(false);
    }
  };

  const clearCover = async () => {
    if (coverBusy || !coverRelPath) return;
    setCoverBusy(true);
    setError("");
    try {
      const updated = await Library.clearCover(book.id);
      setCoverRelPath(updated.coverRelPath);
      onUpdated({
        id: updated.id,
        title: updated.title,
        author: updated.author,
        coverRelPath: updated.coverRelPath,
        collection: updated.collection,
        importedAt: updated.importedAt,
      });
      onNotice("已恢复默认纸质封面");
    } catch (err) {
      setError(`恢复封面失败：${errorText(err)}`);
    } finally {
      setCoverBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("书名不能为空");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const updated = await Library.updateBook({
        id: book.id,
        title: trimmedTitle,
        author: author.trim() || null,
        collection: collection.trim() || null,
      });
      onUpdated({
        id: updated.id,
        title: updated.title,
        author: updated.author,
        coverRelPath: updated.coverRelPath,
        collection: updated.collection,
        importedAt: updated.importedAt,
      });
      onNotice(`已保存《${updated.title}》信息`);
      onClose();
    } catch (err) {
      setError(`保存失败：${errorText(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="book-edit-layer"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="book-edit-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="编辑书籍信息"
      >
        <header className="book-edit-head">
          <h2>编辑书籍信息</h2>
          <button type="button" className="icon-button" onClick={onClose} title="关闭">
            <X size={16} />
          </button>
        </header>

        <form className="book-edit-body" onSubmit={(e) => void submit(e)}>
          <div className="book-edit-cover-col">
            {src ? (
              <div className="shelf-cover is-card">
                <img src={src} alt="" draggable={false} />
                <span className="shelf-cover-spine" aria-hidden />
              </div>
            ) : (
              <div
                className="shelf-cover is-card is-fallback"
                style={{
                  backgroundColor: tone.bg,
                  borderColor: tone.border,
                  color: tone.ink,
                }}
              >
                <span className="shelf-cover-spine" aria-hidden />
                <div className="shelf-cover-frame" style={{ borderColor: tone.border }}>
                  <span className="shelf-cover-rule" style={{ backgroundColor: tone.accent }} />
                  <span className="shelf-cover-title">{previewBook.title}</span>
                  {previewBook.author ? (
                    <span className="shelf-cover-author" style={{ color: tone.accent }}>
                      {previewBook.author}
                    </span>
                  ) : null}
                </div>
              </div>
            )}
            <div className="book-edit-cover-actions">
              <button
                type="button"
                className="pill-button"
                disabled={coverBusy}
                onClick={() => void pickCover()}
              >
                <ImagePlus size={14} />
                {coverBusy ? "处理中…" : "更换封面"}
              </button>
              {coverRelPath ? (
                <button
                  type="button"
                  className="book-edit-reset"
                  disabled={coverBusy}
                  onClick={() => void clearCover()}
                >
                  <RotateCcw size={13} />
                  恢复默认封面
                </button>
              ) : null}
            </div>
          </div>

          <div className="book-edit-fields">
            <label className="book-edit-field">
              <span>书名</span>
              <input
                className="book-edit-input"
                value={title}
                autoFocus
                spellCheck={false}
                placeholder="输入书名"
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>

            <label className="book-edit-field">
              <span>作者</span>
              <input
                className="book-edit-input"
                value={author}
                spellCheck={false}
                placeholder="未知作者"
                onChange={(event) => setAuthor(event.target.value)}
              />
            </label>

            <label className="book-edit-field">
              <span>合集</span>
              <input
                className="book-edit-input"
                value={collection}
                spellCheck={false}
                placeholder="留空为未分组"
                onChange={(event) => setCollection(event.target.value)}
              />
            </label>

            {collections.length > 0 ? (
              <div className="book-edit-chips">
                {collections.map((name) => (
                  <button
                    key={name}
                    type="button"
                    className={collection.trim() === name ? "is-active" : ""}
                    onClick={() => setCollection(collection.trim() === name ? "" : name)}
                  >
                    {name}
                  </button>
                ))}
              </div>
            ) : null}

            {error ? <p className="book-edit-error">{error}</p> : null}

            <div className="book-edit-foot">
              <button type="button" className="pill-button" onClick={onClose}>
                取消
              </button>
              <button type="submit" className="primary-button" disabled={saving}>
                {saving ? "正在保存…" : "保存"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
});

export default BookEditDialog;
