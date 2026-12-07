import { useEffect, useMemo, useRef } from "react";
import { X } from "lucide-react";
import { hrefMatches } from "./settings";
import type { TocEntry } from "./useEpubReader";

interface Props {
  toc: TocEntry[];
  currentHref?: string;
  onJump: (href: string) => void;
  onClose?: () => void;
}

/** 目录浮层：书卡和全屏阅读共用。 */
export default function TocPopover({ toc, currentHref, onJump, onClose }: Props) {
  const activeRef = useRef<HTMLButtonElement | null>(null);

  const activeIndex = useMemo(() => {
    if (!currentHref) return -1;
    const exact = toc.findIndex((entry) => entry.href === currentHref);
    if (exact >= 0) return exact;
    return toc.findIndex((entry) => hrefMatches(entry.href, currentHref));
  }, [toc, currentHref]);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "center" });
  }, [activeIndex]);

  if (toc.length === 0) return null;
  return (
    <div className="toc-popover" aria-label="目录">
      <div className="toc-head">
        <span className="toc-head-title">
          目录
          <small className="toc-count">{toc.length}</small>
        </span>
        {onClose ? (
          <button className="ghost-icon" onClick={onClose} title="关闭目录">
            <X size={14} />
          </button>
        ) : null}
      </div>
      <div className="toc-list">
        {toc.map((entry, i) => {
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
        })}
      </div>
    </div>
  );
}
