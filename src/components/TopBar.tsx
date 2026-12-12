import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  BookPlus,
  Check,
  ChevronDown,
  FolderClosed,
  FolderInput,
  Highlighter,
  Library,
  Maximize2,
  MessageCircle,
  Moon,
  NotebookPen,
  Pencil,
  Plus,
  Search,
  Settings,
  Sun,
  Trash2,
} from "lucide-react";
import { groupByNamedBucket } from "../lib/library";
import type { UiTheme } from "../lib/uiTheme";

export interface BoardOption {
  id: string;
  name: string;
  folder: string | null;
  bookIds?: string[];
}

export type WorkspaceView = "desk" | "library";

interface Props {
  activeView: WorkspaceView;
  bookCount: number;
  boards: BoardOption[];
  activeBoardId: string;
  boardName: string;
  highlightCount: number;
  searchOpen: boolean;
  settingsOpen: boolean;
  uiTheme?: UiTheme;
  onToggleTheme?: () => void;
  onSwitchView: (view: WorkspaceView) => void;
  onAddBook: () => void;
  onOpenExcerpts: () => void;
  onImportNotes: () => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onOpenReader: () => void;
  canRead: boolean;
  onOpenChat: () => void;
  onOpenBoards: () => void;
  onSwitchBoard: (id: string) => void;
  onCreateBoard: () => void;
  onRenameBoard: (id: string, name: string) => void;
  onDeleteBoard: (id: string) => void;
  onSetBoardFolder: (id: string, folder: string) => void;
}

const TopBar = memo(function TopBar({
  activeView,
  bookCount,
  boards,
  activeBoardId,
  boardName,
  highlightCount,
  searchOpen,
  settingsOpen,
  uiTheme = "light",
  onToggleTheme,
  onSwitchView,
  onAddBook,
  onOpenExcerpts,
  onImportNotes,
  onOpenSearch,
  onOpenSettings,
  onOpenReader,
  canRead,
  onOpenChat,
  onOpenBoards,
  onSwitchBoard,
  onCreateBoard,
  onRenameBoard,
  onDeleteBoard,
  onSetBoardFolder,
}: Props) {
  const [open, setOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [movingFolderId, setMovingFolderId] = useState<string | null>(null);
  const [newFolderValue, setNewFolderValue] = useState("");
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const boardGroups = useMemo(
    () => groupByNamedBucket(boards, (b) => b.folder),
    [boards],
  );
  const hasFolders = useMemo(
    () => boardGroups.some((g) => g.name !== ""),
    [boardGroups],
  );
  const folderNames = useMemo(
    () => boardGroups.map((g) => g.name).filter((name) => name !== ""),
    [boardGroups],
  );

  useEffect(() => {
    if (!moreOpen) return;
    const close = (event: MouseEvent) => { if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [moreOpen]);
  useEffect(() => {
    if (!open && !moreOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopPropagation(); setOpen(false); setMoreOpen(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [moreOpen, open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as globalThis.Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteId]);

  const toggleMenu = () => {
    if (!open) onOpenBoards();
    setOpen((v) => !v);
    setRenamingId(null);
    setConfirmDeleteId(null);
    setMovingFolderId(null);
    setNewFolderValue("");
  };

  const handleBoardButtonClick = () => {
    if (activeView === "library") {
      onSwitchView("desk");
      setOpen(false);
      return;
    }
    toggleMenu();
  };

  const startRename = (board: BoardOption) => {
    setRenamingId(board.id);
    setRenameValue(board.name);
    setConfirmDeleteId(null);
    setMovingFolderId(null);
  };

  const commitRename = () => {
    if (!renamingId) return;
    const name = renameValue.trim();
    const current = boards.find((b) => b.id === renamingId);
    if (name && current && name !== current.name) onRenameBoard(renamingId, name);
    setRenamingId(null);
  };

  const secondaryActions: [string, () => void][] = [
    ["对话", onOpenChat],
    ["跨书搜索", onOpenSearch],
    [`摘录 ${highlightCount}`, onOpenExcerpts],
    ["导入笔记", onImportNotes],
    ["添加书籍", onAddBook],
    ...(onToggleTheme ? [[uiTheme === "dark" ? "浅色外观" : "夜间外观", onToggleTheme] as [string, () => void]] : []),
    ["设置", onOpenSettings],
  ];

  const renderBoardRow = (b: BoardOption) => (
    <div key={b.id} className="board-menu-entry">
      <div
        className={`board-menu-row ${b.id === activeBoardId ? "is-active" : ""}`}
      >
        {renamingId === b.id ? (
          <input
            className="board-menu-input"
            value={renameValue}
            autoFocus
            spellCheck={false}
            onChange={(event) => setRenameValue(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitRename();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setRenamingId(null);
              }
            }}
          />
        ) : (
          <button
            className="board-menu-name"
            onClick={() => {
              onSwitchBoard(b.id);
              onSwitchView("desk");
              setOpen(false);
            }}
            title={b.name}
          >
            <span>{b.name}</span>
            {b.id === activeBoardId ? <Check size={13} /> : null}
          </button>
        )}
        {confirmDeleteId === b.id ? (
          <button
            className="board-menu-confirm"
            onClick={() => {
              onDeleteBoard(b.id);
              setConfirmDeleteId(null);
            }}
          >
            确认删除
          </button>
        ) : (
          <>
            <button
              className={`board-menu-action ${movingFolderId === b.id ? "is-active" : ""}`}
              title="移到文件夹"
              onClick={() => {
                setMovingFolderId((prev) => (prev === b.id ? null : b.id));
                setNewFolderValue("");
                setRenamingId(null);
                setConfirmDeleteId(null);
              }}
            >
              <FolderInput size={12} />
            </button>
            <button
              className="board-menu-action"
              title="重命名"
              onClick={() => startRename(b)}
            >
              <Pencil size={12} />
            </button>
            <button
              className="board-menu-action"
              title={boards.length <= 1 ? "至少保留一块画布" : "删除画布"}
              disabled={boards.length <= 1}
              onClick={() => {
                setConfirmDeleteId(b.id);
                setRenamingId(null);
                setMovingFolderId(null);
              }}
            >
              <Trash2 size={12} />
            </button>
          </>
        )}
      </div>
      {movingFolderId === b.id ? (
        <div className="board-menu-move">
          <div className="board-menu-move-chips">
            <button
              type="button"
              className={!(b.folder ?? "").trim() ? "is-active" : ""}
              onClick={() => {
                onSetBoardFolder(b.id, "");
                setMovingFolderId(null);
              }}
            >
              未分组
            </button>
            {folderNames.map((name) => (
              <button
                key={name}
                type="button"
                className={(b.folder ?? "").trim() === name ? "is-active" : ""}
                onClick={() => {
                  onSetBoardFolder(b.id, name);
                  setMovingFolderId(null);
                }}
              >
                {name}
              </button>
            ))}
          </div>
          <form
            className="board-menu-move-new"
            onSubmit={(event) => {
              event.preventDefault();
              const name = newFolderValue.trim();
              if (!name) return;
              onSetBoardFolder(b.id, name);
              setMovingFolderId(null);
              setNewFolderValue("");
            }}
          >
            <input
              value={newFolderValue}
              autoFocus
              spellCheck={false}
              placeholder="新建文件夹…"
              onChange={(event) => setNewFolderValue(event.target.value)}
            />
            <button type="submit">确定</button>
          </form>
        </div>
      ) : null}
    </div>
  );

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="app-mark" aria-hidden>
          <span />
          <span />
          <span />
        </div>
        <nav className="workspace-nav" aria-label="空间切换">
          <button
            className={`workspace-tab ${activeView === "library" ? "is-active" : ""}`}
            onClick={() => {
              setOpen(false);
              onSwitchView(activeView === "library" ? "desk" : "library");
            }}
            title="书架"
            aria-pressed={activeView === "library"}
          >
            <Library size={15} />
            <span>书架</span>
            {bookCount > 0 ? <span className="workspace-count">{bookCount}</span> : null}
          </button>
          <div className="board-switcher" ref={wrapRef}>
            <div
              className={`board-title-group ${activeView === "desk" ? "is-active" : ""} ${
                open ? "is-open" : ""
              }`}
            >
              <button
                className={`board-title ${open ? "is-open" : ""}`}
                onClick={handleBoardButtonClick}
                title={activeView === "library" ? `回到画布「${boardName}」` : "切换画布"}
              >
                <span className="board-name">{boardName}</span>
                <span className="board-kind">画布</span>
                {activeView === "desk" ? (
                  <ChevronDown size={13} className="board-chevron" />
                ) : null}
              </button>
              {activeView === "library" ? (
                <button
                  className="board-caret-btn"
                  onClick={toggleMenu}
                  title="切换或管理画布"
                  aria-label="切换或管理画布"
                >
                  <ChevronDown size={13} />
                </button>
              ) : null}
            </div>
            {open ? (
              <div className="board-menu">
                <div className="board-menu-head">画布</div>
                <div className="board-menu-list">
                  {hasFolders
                    ? boardGroups.map((group) => (
                        <div key={group.name || "__ungrouped__"} className="board-menu-section">
                          <div className="board-menu-group">
                            <FolderClosed size={12} />
                            <span>{group.name || "未分组"}</span>
                            <span className="board-menu-group-count">{group.items.length}</span>
                          </div>
                          {group.items.map(renderBoardRow)}
                        </div>
                      ))
                    : boards.map(renderBoardRow)}
                </div>
                <button
                  className="board-menu-new"
                  onClick={() => {
                    onCreateBoard();
                    onSwitchView("desk");
                    setOpen(false);
                  }}
                >
                  <Plus size={14} />
                  新建画布
                </button>
              </div>
            ) : null}
          </div>
        </nav>
      </div>

      <div className="topbar-right">
        <button
          className="pill-button reader-entry"
          title={canRead ? "全屏阅读当前书（⌘⇧R）" : "先添加一本书"}
          onClick={onOpenReader}
          disabled={!canRead}
        >
          <Maximize2 size={15} />
          全屏阅读
        </button>
        <button
          className="pill-button"
          data-topbar-secondary
          title="对话：和书里的人物、你自己的追问"
          onClick={onOpenChat}
        >
          <MessageCircle size={15} />
          对话
        </button>
        <button
          className={`pill-button ${searchOpen ? "is-active" : ""}`}
          data-topbar-secondary
          title="跨书搜索"
          onClick={onOpenSearch}
        >
          <Search size={15} />
          跨书搜索
        </button>
        <button className="stat stat-button" data-topbar-secondary title="查看所有摘录" onClick={onOpenExcerpts}>
          <Highlighter size={15} />
          <span>摘录 {highlightCount}</span>
        </button>
        <button className="icon-button" data-topbar-secondary onClick={onImportNotes} title="导入笔记">
          <NotebookPen size={17} />
        </button>
        {onToggleTheme ? (
          <button
            className={`icon-button ${uiTheme === "dark" ? "is-active" : ""}`}
            data-topbar-secondary
            onClick={onToggleTheme}
            title={uiTheme === "dark" ? "切换到浅色外观" : "切换到夜间外观"}
            aria-label={uiTheme === "dark" ? "切换到浅色外观" : "切换到夜间外观"}
          >
            {uiTheme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        ) : null}
        <button
          className={`icon-button ${settingsOpen ? "is-active" : ""}`}
          data-topbar-secondary
          onClick={onOpenSettings}
          title="设置"
        >
          <Settings size={17} />
        </button>
        <button className="primary-button" data-topbar-secondary onClick={onAddBook}>
          <BookPlus size={16} />
          添加书籍
        </button>
        <div className="topbar-more" ref={moreRef}>
          <button className="pill-button" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}>更多操作<ChevronDown size={12} /></button>
          {moreOpen ? <div role="menu" className="topbar-more-menu">
            {secondaryActions.map(([label, action]) => <button role="menuitem" key={label} onClick={() => {
              setMoreOpen(false); action();
            }}>{label}</button>)}
          </div> : null}
        </div>
      </div>
    </header>
  );
});

export default TopBar;
