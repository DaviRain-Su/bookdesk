import { useEffect, useRef, useState } from "react";
import { Loader2, Sparkles, X } from "lucide-react";
import { Images } from "../mygo";

interface Props {
  open: boolean;
  onClose: () => void;
  boardId?: string;
  workspaceKey?: string;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

const SIZE_OPTIONS = [
  { value: "1024x1024", label: "方形" },
  { value: "1536x1024", label: "横图" },
  { value: "1024x1536", label: "竖图" },
] as const;

const QUALITY_OPTIONS = [
  { value: "low", label: "草稿" },
  { value: "medium", label: "标准" },
  { value: "high", label: "精绘" },
] as const;

/**
 * AI 生成图片：输入一句话，用 OpenAI 的 GPT Image 画一张，
 * 存进本机 images/ 目录后自动落成画布上的图片卡。生成可能要一两分钟。
 */
export default function ImageGenPanel({ open, onClose, boardId, workspaceKey }: Props) {
  const [prompt, setPrompt] = useState("");
  const [size, setSize] = useState<string>("1024x1024");
  const [quality, setQuality] = useState<string>("medium");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const boardRef = useRef(boardId); boardRef.current = boardId;
  const workspaceRef = useRef(workspaceKey); workspaceRef.current = workspaceKey;
  const closeRef = useRef(onClose); closeRef.current = onClose;
  const generating = useRef(false);

  // 生成中不卸载组件（用 CSS 隐藏），否则未完成的请求会把结果丢在半路。
  useEffect(() => {
    if (!open) return;
    setError("");
  }, [open]);

  const generate = async () => {
    if (generating.current || !prompt.trim()) return;
    generating.current = true;
    const targetBoard = boardRef.current;
    const targetWorkspace = workspaceRef.current;
    setError("");
    setLoading(true);
    try {
      const result = await Images.generate({
        prompt: prompt.trim(),
        size,
        quality,
      });
      if (targetBoard !== boardRef.current || targetWorkspace !== workspaceRef.current) {
        setPendingImage(result.relPath);
        setPrompt("");
        return;
      }
      window.dispatchEvent(new CustomEvent("bookdesk:add-image-card", {
        detail: { relPath: result.relPath, boardId: targetBoard },
      }));
      setPrompt("");
      closeRef.current();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
      generating.current = false;
    }
  };

  return (
    <div className={`imagegen-panel ${open ? "" : "is-hidden"}`} aria-hidden={!open}>
      <header className="lookup-head">
        <div className="lookup-title">
          <Sparkles size={14} />
          <span>AI 生成图片</span>
        </div>
        <button className="ghost-icon" onClick={onClose} title="关闭">
          <X size={14} />
        </button>
      </header>
      <div className="imagegen-body">
        <textarea
          className="imagegen-prompt"
          placeholder="想画什么？例如：水墨风格，一只猫坐在书堆上看书"
          value={prompt}
          rows={3}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void generate();
            }
          }}
        />
        <div className="imagegen-opts">
          <div className="rs-segment">
            {SIZE_OPTIONS.map((option) => (
              <button
                key={option.value}
                className={size === option.value ? "is-active" : ""}
                onClick={() => setSize(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="rs-segment">
            {QUALITY_OPTIONS.map((option) => (
              <button
                key={option.value}
                className={quality === option.value ? "is-active" : ""}
                onClick={() => setQuality(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
        {error ? <p className="lookup-error">{error}</p> : null}
        {pendingImage ? <div className="imagegen-pending" role="status">
          <p>图片已生成。画布已切换，结果已保留。</p>
          <button className="small-primary" onClick={() => {
            window.dispatchEvent(new CustomEvent("bookdesk:add-image-card", {
              detail: { relPath: pendingImage, boardId: boardRef.current },
            }));
            setPendingImage(null); closeRef.current();
          }}>放到当前画布</button>
        </div> : null}
        <button
          className="primary-button imagegen-go"
          onClick={() => void generate()}
          disabled={loading || !!pendingImage || !prompt.trim()}
        >
          {loading ? (
            <>
              <Loader2 size={14} className="spin" />
              生成中，可能要一两分钟…
            </>
          ) : (
            "生成并放到画布"
          )}
        </button>
      </div>
    </div>
  );
}
