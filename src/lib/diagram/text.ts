import type { DiagramScript } from "./types";

/**
 * 中英文混合分词：英文单词按连续字母数字切分，汉字按单字切分。
 * 用于字幕时长估算与 `at` 短语定位。
 */
export function tokenizeText(text: string): string[] {
  const out: string[] = [];
  const re = /[a-z0-9]+(?:'[a-z0-9]+)*|[\u3400-\u9fff\uf900-\ufaff]/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text.toLowerCase())) !== null) {
    out.push(match[0]);
  }
  return out;
}

/** 粗略估算文本在指定字号下的逻辑像素宽度（中文 1em，英文/数字约 0.56em）。 */
export function measureTextEm(text: string): number {
  let width = 0;
  for (const ch of text) {
    if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch)) {
      width += 1.02;
    } else if (ch === " ") {
      width += 0.32;
    } else if (/[ilI1.,!|]/.test(ch)) {
      width += 0.34;
    } else if (/[mwMW]/.test(ch)) {
      width += 0.84;
    } else {
      width += 0.56;
    }
  }
  return width;
}

export function measureMultilineBox(text: string, fontSize: number): { w: number; h: number } {
  const lines = text.split("\n");
  let maxEm = 0;
  for (const line of lines) {
    maxEm = Math.max(maxEm, measureTextEm(line));
  }
  return {
    w: maxEm * fontSize,
    h: Math.max(1, lines.length) * fontSize * 1.32,
  };
}

/** 从 anchor 起查找短语 token 序列在句子 token 序列中的起始下标；未找到返回 -1。 */
export function findPhraseTokens(phrase: string[], words: string[], from = 0): number {
  if (phrase.length === 0 || words.length === 0) return -1;
  const start = Math.max(0, from);
  for (let i = start; i <= words.length - phrase.length; i++) {
    let ok = true;
    for (let j = 0; j < phrase.length; j++) {
      if (words[i + j] !== phrase[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

/** 从模型返回的文本里提取图解 JSON（兼容 ```json 代码块或前后附带简短说明）。 */
export function extractDiagramJson(raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "模型没有返回内容。" };

  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fence?.[1] ?? trimmed).trim();

  const tryParse = (text: string): { ok: true; value: unknown } | null => {
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch {
      return null;
    }
  };

  const direct = tryParse(candidate);
  if (direct) return direct;

  // 退而求其次：定位最外层配对的 { ... }
  const first = candidate.indexOf("{");
  const last = candidate.lastIndexOf("}");
  if (first >= 0 && last > first) {
    const sliced = tryParse(candidate.slice(first, last + 1));
    if (sliced) return sliced;
  }

  return { ok: false, error: "返回的内容不是合法的 JSON 图解剧本。" };
}

/** 快速判断对象是否大致像一个图解剧本。 */
export function isDiagramScript(value: unknown): value is DiagramScript {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { diagram?: unknown }).diagram === 1 &&
    Array.isArray((value as { steps?: unknown }).steps)
  );
}
