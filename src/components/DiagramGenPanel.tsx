import { useEffect, useRef, useState } from "react";
import { Loader2, PenTool, X } from "lucide-react";
import { generateDiagramWithCheck, type DiagramScript } from "../lib/diagram";
import type { LibraryBook } from "./LibraryDrawer";

interface SelectedCardSummary {
  title: string;
  quote: string;
  body: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  boardId?: string;
  books: LibraryBook[];
  activeBookId: string | null;
  boardBookIds: string[];
}

const QUICK_PROMPTS = [
  "画一张当前已读情节的因果流程图",
  "把主要人物和彼此关系画成关系图",
  "按时间顺序梳理到目前为止的关键事件",
  "对比核心概念或观点的差异",
];

function formatSelectedCards(cards: SelectedCardSummary[]): string {
  return cards
    .map((card, i) => {
      const lines: string[] = [`卡片 ${i + 1}`];
      if (card.title) lines.push(`标题：${card.title}`);
      if (card.quote) lines.push(`摘录：${card.quote}`);
      if (card.body) lines.push(`笔记：${card.body}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

/**
 * 画布上的轻量「画图解」浮层（复用 ImageGenPanel 交互形态）：
 * 输入一句话即可生成手绘动态图解卡；等待期间可关掉浮层去做别的，
 * 结果回来后自动落到画布上。自动感知画布上选中的卡片与当前活跃书籍。
 */
export default function DiagramGenPanel({
  open,
  onClose,
  boardId,
  books,
  activeBookId,
  boardBookIds,
}: Props) {
  const [prompt, setPrompt] = useState("");
  const [outputMode, setOutputMode] = useState<"card" | "board">("card");
  const [allowFuture, setAllowFuture] = useState(false);
  const [selectedBookId, setSelectedBookId] = useState<string>("");
  const [selectedCards, setSelectedCards] = useState<SelectedCardSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<{
    script: DiagramScript;
    prompt: string;
    bookId: string;
    source: string;
    allowFuture: boolean;
    repaired: boolean;
    outputMode: "card" | "board";
  } | null>(null);

  const boardRef = useRef(boardId);
  boardRef.current = boardId;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const generating = useRef(false);

  useEffect(() => {
    if (!open) return;
    setError("");
    const preferredBookId =
      activeBookId || boardBookIds[0] || "";
    setSelectedBookId((prev) =>
      prev && books.some((b) => b.id === prev) ? prev : preferredBookId,
    );
    window.dispatchEvent(
      new CustomEvent("bookdesk:query-selected-cards", {
        detail: {
          onReply: (cards: SelectedCardSummary[]) => setSelectedCards(cards),
        },
      }),
    );
  }, [open, activeBookId, boardBookIds, books]);

  const placeDiagram = (item: NonNullable<typeof pending>, targetBoard?: string) => {
    if (item.outputMode === "board") {
      window.dispatchEvent(
        new CustomEvent("bookdesk:layout-diagram-on-board", {
          detail: {
            boardId: targetBoard,
            script: item.script,
            bookId: item.bookId || null,
            source: item.source || item.script.title || "",
          },
        }),
      );
      return;
    }
    window.dispatchEvent(
      new CustomEvent("bookdesk:add-diagram-card", {
        detail: {
          boardId: targetBoard,
          script: item.script,
          title: item.script.title,
          prompt: item.prompt,
          bookId: item.bookId || null,
          source: item.source,
          allowFuture: item.allowFuture,
          repaired: item.repaired,
        },
      }),
    );
  };

  const generate = async () => {
    if (generating.current) return;
    const text = prompt.trim();
    if (!text && selectedCards.length === 0) return;

    generating.current = true;
    const targetBoard = boardRef.current;
    const chosenMode = outputMode;
    const book = books.find((b) => b.id === selectedBookId) ?? null;
    const cardContext = selectedCards.length > 0 ? formatSelectedCards(selectedCards) : "";
    const effectivePrompt =
      text || "请把上面选中的读书卡片整理成一张结构清晰的动态图解。";

    setError("");
    setLoading(true);
    setStatus("正在构思图解…");
    try {
      const outcome = await generateDiagramWithCheck({
        prompt: effectivePrompt,
        bookId: book?.id ?? "",
        bookTitle: book?.title ?? "",
        cardContext,
        allowFuture,
        onStatus: setStatus,
      });
      const payload = {
        script: outcome.script,
        prompt: effectivePrompt,
        bookId: book?.id ?? "",
        source: book?.title ?? "",
        allowFuture,
        repaired: outcome.repaired,
        outputMode: chosenMode,
      };
      if (targetBoard !== boardRef.current) {
        setPending(payload);
        setPrompt("");
        return;
      }
      placeDiagram(payload, targetBoard);
      setPrompt("");
      closeRef.current();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      setStatus("");
      generating.current = false;
    }
  };

  const availableBooks = books.filter(
    (b) => boardBookIds.includes(b.id) || b.id === activeBookId,
  );
  const bookOptions = availableBooks.length > 0 ? availableBooks : books;

  return (
    <div
      className={`imagegen-panel diagramgen-panel ${open ? "" : "is-hidden"}`}
      aria-hidden={!open}
      inert={!open}
    >
      <header className="lookup-head">
        <div className="lookup-title">
          <PenTool size={14} />
          <span>画一张图解</span>
        </div>
        <button className="ghost-icon" onClick={onClose} title="关闭">
          <X size={14} />
        </button>
      </header>
      <div className="imagegen-body">
        {selectedCards.length > 0 ? (
          <div className="diagramgen-context-pill">
            已带入画布上选中的 {selectedCards.length} 张卡片
          </div>
        ) : null}

        <textarea
          className="imagegen-prompt"
          placeholder="想画什么？例如：把前几章的人物关系画出来，或梳理这段论证的因果链"
          value={prompt}
          rows={3}
          disabled={loading}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void generate();
            }
          }}
        />

        <div className="diagramgen-presets">
          {QUICK_PROMPTS.map((item) => (
            <button
              key={item}
              type="button"
              className="diagramgen-chip"
              disabled={loading}
              onClick={() => setPrompt(item)}
            >
              {item}
            </button>
          ))}
        </div>

        <div className="imagegen-row">
          <span className="imagegen-label">落画方式</span>
          <div className="diagramgen-mode" role="radiogroup" aria-label="落画方式">
            <button
              type="button"
              role="radio"
              aria-checked={outputMode === "card"}
              className={outputMode === "card" ? "is-active" : ""}
              disabled={loading}
              onClick={() => setOutputMode("card")}
            >
              手绘动画卡
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={outputMode === "board"}
              className={outputMode === "board" ? "is-active" : ""}
              disabled={loading}
              onClick={() => setOutputMode("board")}
            >
              铺成卡片网
            </button>
          </div>
        </div>

        {bookOptions.length > 0 ? (
          <div className="imagegen-row">
            <label className="imagegen-label" htmlFor="diagram-book-select">
              参考书籍
            </label>
            <select
              id="diagram-book-select"
              className="diagramgen-select"
              value={selectedBookId}
              disabled={loading}
              onChange={(e) => setSelectedBookId(e.target.value)}
            >
              <option value="">不限定书籍</option>
              {bookOptions.map((book) => (
                <option key={book.id} value={book.id}>
                  《{book.title}》
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {selectedBookId ? (
          <label className="diagramgen-future">
            <input
              type="checkbox"
              checked={allowFuture}
              disabled={loading}
              onChange={(e) => setAllowFuture(e.target.checked)}
            />
            <span>允许后续章节（默认只用已读内容防剧透）</span>
          </label>
        ) : null}

        {error ? <p className="imagegen-error">{error}</p> : null}
        {pending ? (
          <div className="imagegen-pending">
            <span>刚才在别的画布发起的图解已生成。</span>
            <button
              type="button"
              className="small-primary"
              onClick={() => {
                placeDiagram(pending, boardRef.current);
                setPending(null);
                closeRef.current();
              }}
            >
              放到当前画布
            </button>
          </div>
        ) : null}

        <div className="imagegen-actions">
          <span className="imagegen-hint">
            {loading ? status || "正在绘制与校验布局…" : "使用当前设置的 AI 引擎 · 自动检查防重叠"}
          </span>
          <button
            type="button"
            className="small-primary"
            disabled={loading || (!prompt.trim() && selectedCards.length === 0)}
            onClick={() => void generate()}
          >
            {loading ? (
              <>
                <Loader2 size={13} className="spin" />
                生成中…
              </>
            ) : outputMode === "board" ? (
              "铺到画布"
            ) : (
              "画到画布"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
