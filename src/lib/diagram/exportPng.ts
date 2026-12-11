import { Share } from "../../mygo";
import { renderDiagramFrame } from "./renderer";
import { compileDiagramTimeline } from "./timeline";
import { DIAGRAM_HEIGHT, DIAGRAM_WIDTH, type DiagramScript } from "./types";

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
