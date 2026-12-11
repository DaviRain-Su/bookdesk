import { memo, useEffect, useRef, useState } from "react";
import {
  BookPlus,
  Check,
  ChevronDown,
  Highlighter,
  Library,
  Maximize2,
  MessageCircle,
  Moon,
  NotebookPen,
  PanelLeft,
  Pencil,
  Plus,
  Search,
  Settings,
  Sun,
  Trash2,
} from "lucide-react";
import type { UiTheme } from "../lib/uiTheme";

export interface BoardOption {
  id: string;
  name: string;
  folder: string | null;
}

interface Props {
  boards: BoardOption[];
  activeBoardId: string;
  boardName: string;
  highlightCount: number;
  searchOpen: boolean;
  settingsOpen: boolean;
  sidebarOpen: boolean;
  uiTheme?: UiTheme;
  onToggleTheme?: () => void;
  onToggleSidebar: () => void;
  onAddBook: () => void;
  onOpenLibrary: () => void;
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
}

const TopBar = memo(function TopBar({
  boards,
  activeBoardId,
  boardName,
  highlightCount,
  searchOpen,
  settingsOpen,
  sidebarOpen,
  uiTheme = "light",
  onToggleTheme,
  onToggleSidebar,
  onAddBook,
  onOpenLibrary,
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
}: Props) {
  const [open, setOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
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

  const toggle = () => {
    if (!open) onOpenBoards();
    setOpen((v) => !v);
    setRenamingId(null);
    setConfirmDeleteId(null);
  };

  const startRename = (board: BoardOption) => {
    setRenamingId(board.id);
    setRenameValue(board.name);
    setConfirmDeleteId(null);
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
    ["跨书搜索", onOpenSearch], [`摘录 ${highlightCount}`, onOpenExcerpts], ["书架", onOpenLibrary],
    ["导入笔记", onImportNotes], ["添加书籍", onAddBook],
    ...(onToggleTheme ? [[uiTheme === "dark" ? "浅色外观" : "夜间外观", onToggleTheme] as [string, () => void]] : []),
    ["设置", onOpenSettings],
  ];

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          className={`icon-button sidebar-toggle ${sidebarOpen ? "is-active" : ""}`}
          onClick={onToggleSidebar}
          title={sidebarOpen ? "收起侧栏" : "展开侧栏"}
        >
          <PanelLeft size={17} />
        </button>
        <div className="app-mark" aria-hidden>
          <span />
          <span />
          <span />
        </div>
        <div className="board-switcher" ref={wrapRef}>
          <button
            className={`board-title ${open ? "is-open" : ""}`}
            onClick={toggle}
            title="切换画布"
          >
            <span className="board-name">{boardName}</span>
            <span className="board-kind">画布</span>
            <ChevronDown size={13} className="board-chevron" />
          </button>
          {open ? (
            <div className="board-menu">
              <div className="board-menu-head">画布</div>
              {boards.map((b) => (
                <div
                  key={b.id}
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
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </>
                  )}
                </div>
              ))}
              <button
                className="board-menu-new"
                onClick={() => {
                  onCreateBoard();
                  setOpen(false);
                }}
              >
                <Plus size={14} />
                新建画布
              </button>
            </div>
          ) : null}
        </div>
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
        <button className="icon-button" data-topbar-secondary onClick={onOpenLibrary} title="书架">
          <Library size={17} />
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
