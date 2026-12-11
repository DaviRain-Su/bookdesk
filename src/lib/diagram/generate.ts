import { Ai, Reading, events, type DiagramBookContext, type DiagramInput } from "../../mygo";
import { readReadingContext } from "../reading";
import { checkDiagramScript, formatCheckFeedback } from "./check";
import { extractDiagramJson, isDiagramScript } from "./text";
import type { DiagramCheckReport, DiagramScript } from "./types";

export interface DiagramBookRef {
  bookId: string;
  bookTitle: string;
}

export interface GenerateDiagramParams {
  prompt: string;
  bookId?: string;
  bookTitle?: string;
  /** 多书联动分析时传入多本书，每本独立解析当前已读进度。 */
  books?: DiagramBookRef[];
  selection?: string;
  explanation?: string;
  cardContext?: string;
  allowFuture?: boolean;
  existingScript?: DiagramScript;
  signal?: AbortSignal;
  onStatus?: (status: string) => void;
}

export interface GenerateDiagramOutcome {
  script: DiagramScript;
  report: DiagramCheckReport;
  repaired: boolean;
}

export class DiagramCancelledError extends Error {
  constructor() {
    super("已停止生成图解。");
    this.name = "DiagramCancelledError";
  }
}

export function isDiagramCancelled(err: unknown): boolean {
  return (
    err instanceof DiagramCancelledError ||
    (err instanceof Error && err.name === "AbortError")
  );
}

/** 根据流式收到的 JSON 文本片段，推算易读的实时进度文案。 */
export function describeDiagramStreamProgress(accumulated: string, repairing: boolean): string {
  const stepMatches = accumulated.match(/"say"\s*:/g);
  const stepCount = stepMatches ? stepMatches.length : 0;
  if (repairing) {
    return stepCount > 0
      ? `正在自动优化布局（已重排 ${stepCount} 步）…`
      : "正在自动优化布局…";
  }
  if (stepCount > 0) {
    return `正在绘制第 ${stepCount} 步…`;
  }
  if (accumulated.includes('"title"')) {
    return "正在规划图解结构…";
  }
  return "正在构思图解…";
}

async function resolveBookProgress(bookId: string): Promise<{
  visibleText: string;
  chapterTitle: string | null;
  currentSpineIndex: number;
}> {
  if (!bookId) {
    return { visibleText: "", chapterTitle: null, currentSpineIndex: 0 };
  }
  const live = readReadingContext(bookId);
  if (live) {
    return {
      visibleText: live.visibleText ?? "",
      chapterTitle: live.chapterTitle ? live.chapterTitle : null,
      currentSpineIndex: live.spineIndex ?? 0,
    };
  }
  // 书架里有、但未打开书卡/全屏阅读的书，回退读持久化阅读进度，保证 spineIndex 准确。
  try {
    const saved = await Reading.getProgress(bookId);
    if (saved) {
      return {
        visibleText: "",
        chapterTitle: saved.chapter ? saved.chapter : null,
        currentSpineIndex: saved.spineIndex ?? 0,
      };
    }
  } catch {
    /* 读取失败时退回第 0 节，不阻断生成 */
  }
  return { visibleText: "", chapterTitle: null, currentSpineIndex: 0 };
}

async function runDiagramTurn(
  input: Omit<DiagramInput, "turnId">,
  options: {
    signal?: AbortSignal;
    repairing: boolean;
    onStatus?: (status: string) => void;
  },
) {
  if (options.signal?.aborted) throw new DiagramCancelledError();

  const turnId = crypto.randomUUID();
  let accumulated = "";
  let lastStatus = "";

  const emitStatus = (text: string) => {
    if (!text || text === lastStatus) return;
    lastStatus = text;
    options.onStatus?.(text);
  };

  let stopStream: (() => void) | undefined;
  try {
    stopStream = events.acpUpdate.on((payload) => {
      if (payload.turnId !== turnId) return;
      if (payload.kind === "text" && payload.text) {
        accumulated += payload.text;
        emitStatus(describeDiagramStreamProgress(accumulated, options.repairing));
      } else if (payload.kind === "tool" && payload.text) {
        emitStatus(payload.text);
      }
    });
  } catch {
    /* 单测或无 mygo 事件通道环境忽略订阅 */
  }

  const onAbort = () => {
    void Ai.cancel(turnId).catch(() => {});
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const reply = await Ai.diagram({ ...input, turnId });
    if (options.signal?.aborted) throw new DiagramCancelledError();
    return reply;
  } finally {
    stopStream?.();
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * 调用后端 Ai.diagram 生成图解剧本，并自动走一遍静态几何校验；
 * 若出现 Error 或较多 Warning（>= 2），静默把报错坐标与修改建议回传给模型自修 1 轮。
 * 支持 AbortSignal 随时取消（同步通知后端 Ai.cancel），并通过 acp:update 实时反馈步骤进度。
 */
export async function generateDiagramWithCheck(
  params: GenerateDiagramParams,
): Promise<GenerateDiagramOutcome> {
  if (params.signal?.aborted) throw new DiagramCancelledError();

  const bookRefs: DiagramBookRef[] = [];
  const seenBooks = new Set<string>();
  for (const item of params.books ?? []) {
    const id = item.bookId.trim();
    if (!id || seenBooks.has(id)) continue;
    seenBooks.add(id);
    bookRefs.push({ bookId: id, bookTitle: item.bookTitle });
  }
  if (bookRefs.length === 0 && params.bookId?.trim()) {
    bookRefs.push({ bookId: params.bookId.trim(), bookTitle: params.bookTitle ?? "" });
  }

  const resolvedBooks: DiagramBookContext[] = await Promise.all(
    bookRefs.map(async (item) => {
      const progress = await resolveBookProgress(item.bookId);
      return {
        bookId: item.bookId,
        bookTitle: item.bookTitle,
        visibleText: progress.visibleText,
        chapterTitle: progress.chapterTitle,
        currentSpineIndex: progress.currentSpineIndex,
      };
    }),
  );
  if (params.signal?.aborted) throw new DiagramCancelledError();

  const primary = resolvedBooks[0];
  const baseInput: Omit<DiagramInput, "existingScript" | "checkFeedback" | "turnId"> = {
    prompt: params.prompt,
    bookId: primary?.bookId ?? "",
    bookTitle: primary?.bookTitle ?? "",
    books: resolvedBooks,
    selection: params.selection ?? "",
    explanation: params.explanation ?? "",
    cardContext: params.cardContext ?? "",
    visibleText: primary?.visibleText ?? "",
    chapterTitle: primary?.chapterTitle ?? null,
    currentSpineIndex: primary?.currentSpineIndex ?? 0,
    allowFuture: Boolean(params.allowFuture),
  };

  params.onStatus?.("正在构思图解…");
  const firstReply = await runDiagramTurn(
    {
      ...baseInput,
      existingScript: params.existingScript ? JSON.stringify(params.existingScript) : "",
      checkFeedback: "",
    },
    { signal: params.signal, repairing: false, onStatus: params.onStatus },
  );
  if (!firstReply.ok) {
    if (params.signal?.aborted) throw new DiagramCancelledError();
    throw new Error(firstReply.message || "生成图解失败，请稍后重试。");
  }

  const firstParsed = extractDiagramJson(firstReply.text);
  let script: DiagramScript | null = null;
  let report: DiagramCheckReport = { errors: [], warnings: [] };
  let repairFeedback = "";

  if (!firstParsed.ok) {
    repairFeedback = `错误: ${firstParsed.error} 请只输出一个合法 JSON 对象，字段 diagram 为 1。`;
  } else {
    report = checkDiagramScript(firstParsed.value);
    if (report.errors.length === 0 && isDiagramScript(firstParsed.value)) {
      script = firstParsed.value;
    }
    if (report.errors.length > 0 || report.warnings.length >= 2) {
      repairFeedback = formatCheckFeedback(report);
    }
  }

  if (!repairFeedback && script) {
    return { script, report, repaired: false };
  }

  if (params.signal?.aborted) throw new DiagramCancelledError();

  // 静默自修一轮
  params.onStatus?.(
    report.errors.length > 0 ? "发现结构问题，正在自动修正…" : "发现排版拥挤，正在自动优化布局…",
  );
  const repairReply = await runDiagramTurn(
    {
      ...baseInput,
      prompt: params.prompt,
      existingScript: firstParsed.ok
        ? JSON.stringify(firstParsed.value)
        : firstReply.text.slice(0, 8000),
      checkFeedback: repairFeedback,
    },
    { signal: params.signal, repairing: true, onStatus: params.onStatus },
  );

  if (repairReply.ok) {
    const secondParsed = extractDiagramJson(repairReply.text);
    if (secondParsed.ok) {
      const secondReport = checkDiagramScript(secondParsed.value);
      if (secondReport.errors.length === 0 && isDiagramScript(secondParsed.value)) {
        if (script && report.warnings.length < secondReport.warnings.length) {
          return { script, report, repaired: false };
        }
        return { script: secondParsed.value, report: secondReport, repaired: true };
      }
      if (!script) {
        throw new Error(
          secondReport.errors[0] || "图解脚本仍有语法错误，请换个说法再试。",
        );
      }
    }
  }

  if (script) {
    return { script, report, repaired: false };
  }
  throw new Error(report.errors[0] || "模型没有输出可渲染的图解脚本，请换个说法再试。");
}
