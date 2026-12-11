import { useEffect, useMemo, useRef, useState } from "react";
import { PenTool, Square, X } from "lucide-react";
import {
  generateDiagramWithCheck,
  isDiagramCancelled,
  type DiagramBookRef,
} from "../lib/diagram/generate";
import type { DiagramScript } from "../lib/diagram/types";
import { emitBookdesk } from "../lib/events";
import type { LibraryBook } from "../lib/library";

interface BoardCardSummary {
  id: string;
  title: string;
  quote: string;
  body: string;
  source: string;
  bookId: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  boardId?: string;
  books: LibraryBook[];
  activeBookId: string | null;
  boardBookIds: string[];
}

const SINGLE_PROMPTS = [
  "画一张当前已读情节的因果流程图",
  "把主要人物和彼此关系画成关系图",
  "按时间顺序梳理到目前为止的关键事件",
  "对比核心概念或观点的差异",
];

const MULTI_PROMPTS = [
  "对比这几本书的核心观点与分歧",
  "把这块画布上的卡片归类串联成知识网",
  "梳理这几本书之间的思想呼应与演进",
  "提炼跨书共同主题并列出各自依据",
];

function formatBoardCards(
  cards: BoardCardSummary[],
  bookTitleById: Map<string, string>,
): string {
  return cards
    .map((card, i) => {
      const origin =
        card.source.trim() ||
        (card.bookId ? bookTitleById.get(card.bookId) ?? "" : "");
      const header = origin
        ? `卡片 ${i + 1} [id=${card.id}]（出处：${origin}）`
        : `卡片 ${i + 1} [id=${card.id}]`;
      const lines: string[] = [header];
      if (card.title) lines.push(`标题：${card.title}`);
      if (card.quote) lines.push(`摘录：${card.quote}`);
      if (card.body) lines.push(`笔记：${card.body}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

/**
 * 画布上的轻量「画图解」浮层：
 * 支持单书深度梳理，也支持在专题分析白板上多选书籍 + 整板/选中卡片做跨书对照、归类与自动回连原卡。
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
  const [selectedBookIds, setSelectedBookIds] = useState<string[]>([]);
  const [selectedCards, setSelectedCards] = useState<BoardCardSummary[]>([]);
  const [allBoardCards, setAllBoardCards] = useState<BoardCardSummary[]>([]);
  const [cardScope, setCardScope] = useState<"selected" | "all" | "none">("none");
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<{
    script: DiagramScript;
    prompt: string;
    bookId: string;
    sourceBooks: DiagramBookRef[];
    source: string;
    allowFuture: boolean;
    repaired: boolean;
    outputMode: "card" | "board";
    sourceCardIds: string[];
  } | null>(null);

  const boardRef = useRef(boardId);
  boardRef.current = boardId;
  const lastBoardIdRef = useRef<string | undefined>(boardId);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const generating = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const bookTitleById = useMemo(
    () => new Map(books.map((b) => [b.id, b.title])),
    [books],
  );

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const stopGenerate = () => {
    abortRef.current?.abort();
    abortRef.current = null;
  };

  useEffect(() => {
    if (!open) return;
    setError("");
    const boardSwitched = lastBoardIdRef.current !== boardId;
    lastBoardIdRef.current = boardId;

    emitBookdesk("bookdesk:query-board-cards", {
      onReply: (payload) => {
        setSelectedCards(payload.selected);
        setAllBoardCards(payload.all);
        if (payload.selected.length > 0) {
          setCardScope("selected");
        } else if (payload.all.length > 0) {
          setCardScope("all");
        } else {
          setCardScope("none");
        }

        // 切换到新画布时重新按当前画布的书与卡片推导默认勾选，避免沿用上一块画布的选择
        setSelectedBookIds((prev) => {
          const validPrev = boardSwitched
            ? []
            : prev.filter((id) => books.some((b) => b.id === id));
          if (validPrev.length > 0) return validPrev;
          const derived = new Set<string>();
          if (activeBookId && books.some((b) => b.id === activeBookId)) {
            derived.add(activeBookId);
          }
          for (const bid of boardBookIds) {
            if (books.some((b) => b.id === bid)) derived.add(bid);
          }
          for (const card of payload.selected.length > 0 ? payload.selected : payload.all) {
            if (card.bookId && books.some((b) => b.id === card.bookId)) {
              derived.add(card.bookId);
            }
          }
          return [...derived].slice(0, 4);
        });
      },
    });
  }, [open, boardId, activeBookId, boardBookIds, books]);

  const toggleBook = (bookId: string) => {
    setSelectedBookIds((prev) =>
      prev.includes(bookId)
        ? prev.filter((id) => id !== bookId)
        : prev.length >= 4
          ? prev
          : [...prev, bookId],
    );
  };

  const activeCards =
    cardScope === "selected"
      ? selectedCards
      : cardScope === "all"
        ? allBoardCards
        : [];

  const placeDiagram = (item: NonNullable<typeof pending>, targetBoard?: string) => {
    if (item.outputMode === "board") {
      emitBookdesk("bookdesk:layout-diagram-on-board", {
        boardId: targetBoard,
        script: item.script,
        bookId: item.bookId || null,
        source: item.source || item.script.title || "",
        sourceCardIds: item.sourceCardIds,
      });
      return;
    }
    emitBookdesk("bookdesk:add-diagram-card", {
      boardId: targetBoard,
      script: item.script,
      title: item.script.title,
      prompt: item.prompt,
      bookId: item.bookId || null,
      sourceBooks: item.sourceBooks,
      source: item.source,
      allowFuture: item.allowFuture,
      repaired: item.repaired,
      sourceCardIds: item.sourceCardIds,
    });
  };

  const generate = async () => {
    if (generating.current) return;
    const text = prompt.trim();
    if (!text && activeCards.length === 0 && selectedBookIds.length === 0) return;

    generating.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    const targetBoard = boardRef.current;
    const chosenMode = outputMode;
    const chosenBooks = selectedBookIds
      .map((id) => books.find((b) => b.id === id))
      .filter((b): b is LibraryBook => Boolean(b));
    const cardsUsed = activeCards.slice(0, 24);
    const cardContext =
      cardsUsed.length > 0 ? formatBoardCards(cardsUsed, bookTitleById) : "";
    const sourceCardIds = cardsUsed.map((c) => c.id);
    const sourceLabel =
      chosenBooks.length > 1
        ? chosenBooks.map((b) => `《${b.title}》`).join(" × ")
        : chosenBooks[0]?.title ?? "";
    const effectivePrompt =
      text ||
      (chosenBooks.length > 1 || cardsUsed.length > 1
        ? "请把上面这些书籍与卡片内容做交叉对照、归类串联，生成一张清晰的关联图解。"
        : "请把上面选中的读书内容整理成一张结构清晰的动态图解。");

    setError("");
    setLoading(true);
    setStatus("正在构思图解…");
    try {
      const sourceBooks = chosenBooks.map((b) => ({ bookId: b.id, bookTitle: b.title }));
      const outcome = await generateDiagramWithCheck({
        prompt: effectivePrompt,
        books: sourceBooks,
        cardContext,
        allowFuture,
        signal: controller.signal,
        onStatus: setStatus,
      });
      const payload = {
        script: outcome.script,
        prompt: effectivePrompt,
        bookId: chosenBooks.length === 1 ? chosenBooks[0]!.id : "",
        sourceBooks,
        source: sourceLabel,
        allowFuture,
        repaired: outcome.repaired,
        outputMode: chosenMode,
        sourceCardIds,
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
      if (!isDiagramCancelled(err)) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
      setStatus("");
      generating.current = false;
    }
  };

  // 把当前画布上的书和已选中的书排在前面，其余书架书籍跟在后面，方便跨书点选。
  const sortedBooks = useMemo(() => {
    const priority = new Set<string>([
      ...(activeBookId ? [activeBookId] : []),
      ...boardBookIds,
      ...selectedBookIds,
    ]);
    return [...books].sort((a, b) => Number(priority.has(b.id)) - Number(priority.has(a.id)));
  }, [books, activeBookId, boardBookIds, selectedBookIds]);

  const isMultiContext =
    selectedBookIds.length > 1 ||
    (activeCards.length > 1 &&
      new Set(activeCards.map((c) => c.bookId || c.source).filter(Boolean)).size > 1);
  const quickPrompts = isMultiContext ? MULTI_PROMPTS : SINGLE_PROMPTS;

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
        {allBoardCards.length > 0 ? (
          <div className="imagegen-row">
            <span className="imagegen-label">画布卡片</span>
            <div className="diagramgen-scope" role="radiogroup" aria-label="画布卡片范围">
              {selectedCards.length > 0 ? (
                <button
                  type="button"
                  role="radio"
                  aria-checked={cardScope === "selected"}
                  className={cardScope === "selected" ? "is-active" : ""}
                  disabled={loading}
                  onClick={() => setCardScope("selected")}
                >
                  已选 {selectedCards.length} 张
                </button>
              ) : null}
              <button
                type="button"
                role="radio"
                aria-checked={cardScope === "all"}
                className={cardScope === "all" ? "is-active" : ""}
                disabled={loading}
                onClick={() => setCardScope("all")}
              >
                整块画布 ({allBoardCards.length})
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={cardScope === "none"}
                className={cardScope === "none" ? "is-active" : ""}
                disabled={loading}
                onClick={() => setCardScope("none")}
              >
                不带卡片
              </button>
            </div>
          </div>
        ) : null}

        <textarea
          className="imagegen-prompt"
          placeholder={
            isMultiContext
              ? "想怎么关联分析？例如：对比这几本书对同一问题的看法，并连回原始摘录卡"
              : "想画什么？例如：把前几章的人物关系画出来，或梳理这段论证的因果链"
          }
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
          {quickPrompts.map((item) => (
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

        {sortedBooks.length > 0 ? (
          <div className="diagramgen-books-block">
            <div className="diagramgen-books-head">
              <span className="imagegen-label">参考书籍（可多选，最多 4 本）</span>
              {selectedBookIds.length > 0 ? (
                <button
                  type="button"
                  className="diagramgen-clear-books"
                  disabled={loading}
                  onClick={() => setSelectedBookIds([])}
                >
                  清空
                </button>
              ) : null}
            </div>
            <div className="diagramgen-book-pills" role="group" aria-label="参考书籍">
              {sortedBooks.map((book) => {
                const picked = selectedBookIds.includes(book.id);
                const disabled = loading || (!picked && selectedBookIds.length >= 4);
                return (
                  <button
                    key={book.id}
                    type="button"
                    aria-pressed={picked}
                    className={`diagramgen-book-pill ${picked ? "is-picked" : ""}`}
                    disabled={disabled}
                    onClick={() => toggleBook(book.id)}
                    title={book.title}
                  >
                    《{book.title}》
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {selectedBookIds.length > 0 ? (
          <label className="diagramgen-future">
            <input
              type="checkbox"
              checked={allowFuture}
              disabled={loading}
              onChange={(e) => setAllowFuture(e.target.checked)}
            />
            <span>允许后续章节（默认每本书各自只用已读内容防剧透）</span>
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
            {loading
              ? status || "正在绘制与校验布局…"
              : isMultiContext
                ? `跨书联动 · 自动标注出处并回连原卡`
                : "使用当前设置的 AI 引擎 · 自动检查防重叠"}
          </span>
          {loading ? (
            <button
              type="button"
              className="small-danger"
              onClick={stopGenerate}
              title="停止生成"
            >
              <Square size={12} />
              停止
            </button>
          ) : (
            <button
              type="button"
              className="small-primary"
              disabled={!prompt.trim() && activeCards.length === 0 && selectedBookIds.length === 0}
              onClick={() => void generate()}
            >
              {outputMode === "board" ? "铺到画布" : "画到画布"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
