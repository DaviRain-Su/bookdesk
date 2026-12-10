import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import type { CommentDraft } from "./useEpubReader";

interface Props {
  draft: CommentDraft;
  onSave: (highlightId: string, text: string) => void;
  onDismiss: () => void;
}

/**
 * 划线评论编辑器：跟在划选浮层同一个位置弹出。
 * Esc 取消；保存后划线上会出现虚线角标，再次点「评论」可以接着改。
 */
export default function CommentPopover({ draft, onSave, onDismiss }: Props) {
  const [text, setText] = useState(draft.text);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [draft.highlightId]);

  // Esc 先关评论框，不冒泡给全屏阅读的退出快捷键；capture 阶段拦下即可。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [onDismiss]);

  // ⌘/Ctrl+Enter 直接保存，写完不用挪鼠标。
  const submit = () => {
    onSave(draft.highlightId, text);
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div
      className={`comment-popover ${draft.flip ? "is-flipped" : ""}`}
      style={{ left: draft.x, top: draft.y }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <textarea
        ref={inputRef}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="写点想法…"
        rows={3}
      />
      <div className="comment-actions">
        <span className="comment-hint">⌘↩ 保存</span>
        {draft.text ? (
          <button
            className="is-danger"
            onClick={() => onSave(draft.highlightId, "")}
            title="删除这条评论"
          >
            <Trash2 size={13} />
            删除
          </button>
        ) : null}
        <button className="is-primary" onClick={submit} disabled={!text.trim()}>
          保存
        </button>
      </div>
    </div>
  );
}
