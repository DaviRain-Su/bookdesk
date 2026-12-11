import { useEffect, useMemo, useRef, useState } from "react";
import { Bookmark as BookmarkIcon, Trash2, X } from "lucide-react";
import type { Bookmark } from "../../mygo";
import { hrefMatches } from "./settings";
import type { TocEntry } from "./useEpubReader";

interface Props {
  toc: TocEntry[];
  currentHref?: string;
  onJump: (href: string) => void;
  onClose?: () => void;
  bookmarks?: Bookmark[];
  onJumpBookmark?: (cfi: string) => void;
  onDeleteBookmark?: (id: string) => void;
}

function formatBookmarkDate(unixSeconds: number): string {
  if (!unixSeconds) return "";
  return new Date(unixSeconds * 1000).toLocaleDateString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
  });
}

/** 目录与书签浮层：书卡仅用目录，全屏阅读额外带书签切换。 */
export default function TocPopover({
  toc,
  currentHref,
  onJump,
  onClose,
  bookmarks,
  onJumpBookmark,
  onDeleteBookmark,
}: Props) {
  const activeRef = useRef<HTMLButtonElement | null>(null);
  const [tab, setTab] = useState<"toc" | "bookmarks">("toc");
  const hasBookmarks = bookmarks !== undefined;

  const activeIndex = useMemo(() => {
    if (!currentHref) return -1;
    const exact = toc.findIndex((entry) => entry.href === currentHref);
    if (exact >= 0) return exact;
    return toc.findIndex((entry) => hrefMatches(entry.href, currentHref));
  }, [toc, currentHref]);

  useEffect(() => {
    if (tab === "toc") {
      activeRef.current?.scrollIntoView({ block: "center" });
    }
  }, [activeIndex, tab]);

  if (toc.length === 0 && !hasBookmarks) return null;

  return (
    <div className="toc-popover" aria-label={tab === "bookmarks" ? "书签" : "目录"}>
      <div className="toc-head">
        {hasBookmarks ? (
          <div className="toc-tabs">
            <button
              type="button"
              className={`toc-tab ${tab === "toc" ? "is-active" : ""}`}
              onClick={() => setTab("toc")}
            >
              目录
              <small className="toc-count">{toc.length}</small>
            </button>
            <button
              type="button"
              className={`toc-tab ${tab === "bookmarks" ? "is-active" : ""}`}
              onClick={() => setTab("bookmarks")}
            >
              书签
              <small className="toc-count">{bookmarks.length}</small>
            </button>
          </div>
        ) : (
          <span className="toc-head-title">
            目录
            <small className="toc-count">{toc.length}</small>
          </span>
        )}
        {onClose ? (
          <button className="ghost-icon" onClick={onClose} title="关闭">
            <X size={14} />
          </button>
        ) : null}
      </div>

      {tab === "bookmarks" && hasBookmarks ? (
        <div className="toc-list">
          {bookmarks.length === 0 ? (
            <div className="toc-empty">还没有书签，点顶栏书签按钮收藏当前页。</div>
          ) : (
            bookmarks.map((bm) => (
              <div key={bm.id} className="toc-bm-row">
                <button
                  type="button"
                  className="toc-item toc-bm-jump"
                  onClick={() => onJumpBookmark?.(bm.cfi)}
                >
                  <BookmarkIcon size={12} />
                  <span className="toc-bm-label">
                    {bm.pageLabel || `第 ${bm.spineIndex + 1} 章`}
                  </span>
                  <small className="toc-bm-date">{formatBookmarkDate(bm.createdAt)}</small>
                </button>
                {onDeleteBookmark ? (
                  <button
                    type="button"
                    className="toc-bm-del"
                    title="移除书签"
                    aria-label="移除书签"
                    onClick={() => onDeleteBookmark(bm.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                ) : null}
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="toc-list">
          {toc.length === 0 ? (
            <div className="toc-empty">这本书没有目录。</div>
          ) : (
            toc.map((entry, i) => {
              const isActive = i === activeIndex;
              return (
                <button
                  key={`${entry.href}-${i}`}
                  ref={isActive ? activeRef : undefined}
                  className={`toc-item${isActive ? " is-active" : ""}`}
                  aria-current={isActive ? "location" : undefined}
                  style={{ paddingLeft: 12 + entry.depth * 14 }}
                  onClick={() => onJump(entry.href)}
                >
                  {entry.label}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
