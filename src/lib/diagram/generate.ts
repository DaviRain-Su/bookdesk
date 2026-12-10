import { Ai, type DiagramInput } from "../../mygo";
import { readReadingContext } from "../reading";
import { checkDiagramScript, formatCheckFeedback } from "./check";
import { extractDiagramJson, isDiagramScript } from "./text";
import type { DiagramCheckReport, DiagramScript } from "./types";

export interface GenerateDiagramParams {
  prompt: string;
  bookId?: string;
  bookTitle?: string;
  selection?: string;
  explanation?: string;
  cardContext?: string;
  allowFuture?: boolean;
  existingScript?: DiagramScript;
  onStatus?: (status: string) => void;
}

export interface GenerateDiagramOutcome {
  script: DiagramScript;
  report: DiagramCheckReport;
  repaired: boolean;
}

/**
 * 调用后端 Ai.diagram 生成图解剧本，并自动走一遍静态几何校验；
 * 若出现 Error 或较多 Warning（>= 2），静默把报错坐标与修改建议回传给模型自修 1 轮。
 */
export async function generateDiagramWithCheck(
  params: GenerateDiagramParams,
): Promise<GenerateDiagramOutcome> {
  const snapshot = params.bookId ? readReadingContext(params.bookId) : null;
  const baseInput: Omit<DiagramInput, "existingScript" | "checkFeedback" | "turnId"> = {
    prompt: params.prompt,
    bookId: params.bookId ?? "",
    bookTitle: params.bookTitle ?? "",
    selection: params.selection ?? "",
    explanation: params.explanation ?? "",
    cardContext: params.cardContext ?? "",
    visibleText: snapshot?.visibleText ?? "",
    chapterTitle: snapshot?.chapterTitle ? snapshot.chapterTitle : null,
    currentSpineIndex: snapshot?.spineIndex ?? 0,
    allowFuture: Boolean(params.allowFuture),
  };

  params.onStatus?.("正在构思图解…");
  const firstReply = await Ai.diagram({
    ...baseInput,
    existingScript: params.existingScript ? JSON.stringify(params.existingScript) : "",
    checkFeedback: "",
    turnId: crypto.randomUUID(),
  });
  if (!firstReply.ok) {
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

  // 静默自修一轮
  params.onStatus?.(
    report.errors.length > 0 ? "发现结构问题，正在自动修正…" : "发现排版拥挤，正在自动优化布局…",
  );
  const repairReply = await Ai.diagram({
    ...baseInput,
    prompt: params.prompt,
    existingScript: firstParsed.ok
      ? JSON.stringify(firstParsed.value)
      : firstReply.text.slice(0, 8000),
    checkFeedback: repairFeedback,
    turnId: crypto.randomUUID(),
  });

  if (repairReply.ok) {
    const secondParsed = extractDiagramJson(repairReply.text);
    if (secondParsed.ok) {
      const secondReport = checkDiagramScript(secondParsed.value);
      if (secondReport.errors.length === 0 && isDiagramScript(secondParsed.value)) {
        // 如果第一版已经无错且警告更少，保留第一版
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
