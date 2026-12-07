import { BookOpen, BookPlus, FileOutput, FolderInput, Plus, Trash2, X } from "lucide-react";
import { EXPORT_BOOK_EVENT } from "../lib/share";

export interface LibraryBook {
  id: string;
  title: string;
  author: string | null;
  coverRelPath: string | null;
  collection: string | null;
}

interface Props {
  open: boolean;
  books: LibraryBook[];
  onClose: () => void;
  onAdd: (book: LibraryBook) => void;
  onRead: (book: LibraryBook) => void;
  onImport: () => void;
  onImportFolder: () => void;
  onDelete: (book: LibraryBook) => void;
}

export function coverSrc(book: LibraryBook): string | null {
  return book.coverRelPath ? `books://localhost/cover/${book.id}` : null;
}

export default function LibraryDrawer({
  open,
  books,
  onClose,
  onAdd,
  onRead,
  onImport,
  onImportFolder,
  onDelete,
}: Props) {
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
            <span className="drawer-sub">{books.length} 本书</span>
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
          ) : (
            books.map((book) => {
              const src = coverSrc(book);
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
                      <span className="library-author">{book.author || "未知作者"}</span>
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
                      onClick={() =>
                        window.dispatchEvent(
                          new CustomEvent(EXPORT_BOOK_EVENT, { detail: { bookId: book.id } }),
                        )
                      }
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
