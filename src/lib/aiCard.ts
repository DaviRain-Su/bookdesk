export type AiCardMode = "ask" | "explain" | "translate";

export interface LinkableNode {
  id: string;
  type?: string;
  data?: {
    quote?: string;
    sourceBookId?: string | null;
    quoteLocation?: { bookId?: string; cfi?: string | null } | null;
    kind?: string;
  };
}

export interface AiCardLinkPlan {
  excerptId: string;
  createExcerpt: boolean;
  aiId: string;
  title: string;
}

/** 没有已有划线、而且这次也没存上划线时，不要再落 AI 卡。 */
export function canSaveAiCard(existingHighlightId: string | undefined, savedHighlightId: string | null): boolean {
  if (existingHighlightId) return true;
  return Boolean(savedHighlightId);
}

export function normalizeQuote(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function aiCardTitle(mode: AiCardMode): string {
  switch (mode) {
    case "explain":
      return "AI 解释";
    case "translate":
      return "AI 翻译";
    case "ask":
      return "问 AI";
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

export function asAiCardMode(mode: string | undefined): AiCardMode {
  switch (mode) {
    case "ask":
    case "explain":
    case "translate":
      return mode;
    default:
      return "explain";
  }
}

function sameBook(node: LinkableNode, bookId: string): boolean {
  const source = node.data?.sourceBookId ?? node.data?.quoteLocation?.bookId ?? null;
  return !source || source === bookId;
}

/** 找到这段划线已经落在画布上的摘录卡。AI 回答卡不能当成摘录卡再连一次。 */
export function findExcerptNode(
  nodes: LinkableNode[],
  bookId: string,
  quote: string,
  cfi: string | null,
): LinkableNode | null {
  const wanted = normalizeQuote(quote);
  if (cfi) {
    const byCfi = nodes.find((node) => {
      if (node.type !== "text" || node.data?.kind === "ai" || !sameBook(node, bookId)) return false;
      return (node.data?.quoteLocation?.cfi ?? null) === cfi;
    });
    if (byCfi) return byCfi;
  }
  if (!wanted) return null;
  return (
    nodes.find((node) => {
      if (node.type !== "text" || node.data?.kind === "ai" || !sameBook(node, bookId)) return false;
      const nodeCfi = node.data?.quoteLocation?.cfi ?? null;
      if (cfi && nodeCfi && nodeCfi !== cfi) return false;
      return normalizeQuote(node.data?.quote ?? "") === wanted;
    }) ?? null
  );
}

/**
 * 决定摘录卡和 AI 卡怎么连。摘录卡已在画布上就复用，否则用传入的 excerptId 新建。
 */
export function planAiCardLink(input: {
  nodes: LinkableNode[];
  bookId: string;
  quote: string;
  cfi: string | null;
  mode: AiCardMode;
  excerptId: string;
  aiId: string;
}): AiCardLinkPlan {
  const existing = findExcerptNode(input.nodes, input.bookId, input.quote, input.cfi);
  return {
    excerptId: existing?.id ?? input.excerptId,
    createExcerpt: !existing,
    aiId: input.aiId,
    title: aiCardTitle(input.mode),
  };
}
