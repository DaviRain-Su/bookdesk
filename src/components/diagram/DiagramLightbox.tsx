import { useEffect } from "react";
import { Copy, ImageDown, X } from "lucide-react";
import {
  copyDiagramPNG,
  exportDiagramPNG,
  renderDiagramSnapshotPNG,
} from "../../lib/diagram/exportPng";
import type { DiagramScript } from "../../lib/diagram/types";
import DiagramPlayer from "./DiagramPlayer";

export { renderDiagramSnapshotPNG, exportDiagramPNG, copyDiagramPNG };

export interface DiagramPreviewRequest {
  title: string;
  source?: string;
  script: DiagramScript;
}

interface Props {
  request: DiagramPreviewRequest | null;
  onClose: () => void;
  onNotice?: (message: string, kind?: "info" | "error") => void;
}

export default function DiagramLightbox({ request, onClose, onNotice }: Props) {
  useEffect(() => {
    if (!request) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [request, onClose]);

  if (!request) return null;

  const handleSave = async () => {
    try {
      const res = await exportDiagramPNG(request.script, request.title);
      if (res.saved) onNotice?.("已保存图解图片", "info");
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : "保存图片失败", "error");
    }
  };

  const handleCopy = async () => {
    try {
      await copyDiagramPNG(request.script);
      onNotice?.("已复制图解图片", "info");
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : "复制图片失败", "error");
    }
  };

  return (
    <div className="diagram-lightbox-layer" role="dialog" aria-label={request.title}>
      <div className="diagram-lightbox-backdrop" onClick={onClose} />
      <section className="diagram-lightbox-panel">
        <header className="diagram-lightbox-head">
          <div className="diagram-lightbox-titles">
            <h2>{request.title}</h2>
            {request.source ? <span>{request.source}</span> : null}
          </div>
          <div className="diagram-lightbox-actions">
            <button
              type="button"
              className="diagram-refine-toggle"
              onClick={() => void handleCopy()}
              title="复制高清 PNG 到剪贴板"
            >
              <Copy size={13} />
              复制图片
            </button>
            <button
              type="button"
              className="diagram-refine-toggle"
              onClick={() => void handleSave()}
              title="保存为本地 PNG 图片"
            >
              <ImageDown size={13} />
              保存 PNG
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={onClose}
              title="关闭（Esc）"
            >
              <X size={17} />
            </button>
          </div>
        </header>
        <div className="diagram-lightbox-body">
          <DiagramPlayer script={request.script} autoPlay keyboardControls />
        </div>
      </section>
    </div>
  );
}
