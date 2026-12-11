import { useEffect } from "react";
import { Copy, ImageDown, X } from "lucide-react";
import {
  DIAGRAM_HEIGHT,
  DIAGRAM_WIDTH,
  compileDiagramTimeline,
  renderDiagramFrame,
  type DiagramScript,
} from "../../lib/diagram";
import { Share } from "../../mygo";
import DiagramPlayer from "./DiagramPlayer";

/** 将图解的完整尾帧离屏渲染为 2x 高清 PNG data URL。 */
export function renderDiagramSnapshotPNG(script: DiagramScript): string {
  const canvas = document.createElement("canvas");
  canvas.width = DIAGRAM_WIDTH * 2;
  canvas.height = DIAGRAM_HEIGHT * 2;
  const timeline = compileDiagramTimeline(script);
  renderDiagramFrame(canvas, script, timeline, timeline.duration, {
    showCaption: false,
  });
  return canvas.toDataURL("image/png");
}

export async function exportDiagramPNG(
  script: DiagramScript,
  title: string,
): Promise<{ saved: boolean; path?: string }> {
  const dataUrl = renderDiagramSnapshotPNG(script);
  try {
    const res = await Share.saveDiagramPNG(title || script.title || "图解", dataUrl);
    if (res.cancelled) return { saved: false };
    return { saved: true, path: res.path };
  } catch {
    // 浏览器预览环境没有原生保存框时，退回浏览器下载
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = `${(title || script.title || "diagram").replace(/[/\\:*?"<>|]/g, "_")}.png`;
    a.click();
    return { saved: true };
  }
}

export async function copyDiagramPNG(script: DiagramScript): Promise<void> {
  const dataUrl = renderDiagramSnapshotPNG(script);
  try {
    await Share.copyDiagramPNG(dataUrl);
  } catch {
    if (navigator.clipboard && typeof ClipboardItem !== "undefined") {
      const blob = await (await fetch(dataUrl)).blob();
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      return;
    }
    throw new Error("当前环境无法写入剪贴板");
  }
}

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
