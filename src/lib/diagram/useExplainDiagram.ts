import { useEffect, useRef, useState } from "react";
import { emitBookdesk } from "../events";
import type { BookLocation } from "../../types";
import { generateDiagramWithCheck, isDiagramCancelled } from "./generate";
import type { DiagramScript } from "./types";

interface ExplainDiagramParams {
  bookId: string;
  bookTitle: string;
  selection: string;
  source: string;
  location?: BookLocation | null;
  allowFuture: boolean;
  sending: boolean;
  getExplanation: () => string;
  enabled?: boolean;
  resetKey?: string;
}

const DEFAULT_EXPLAIN_DIAGRAM_PROMPT =
  "把这段阅读内容和解释画成一张清晰的动态图解，突出核心概念与关系。";

/** 从划选问答/解释结果原地生成动态图解并在画布上复用同一张图解卡。 */
export function useExplainDiagram(params: ExplainDiagramParams) {
  const [drawing, setDrawing] = useState(false);
  const [drawStatus, setDrawStatus] = useState("");
  const [drawError, setDrawError] = useState("");
  const [diagram, setDiagram] = useState<DiagramScript | null>(null);
  const diagramNodeIdRef = useRef<string | null>(null);
  const drawAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (params.resetKey === undefined) return;
    drawAbortRef.current?.abort();
    drawAbortRef.current = null;
    diagramNodeIdRef.current = null;
    setDrawing(false);
    setDrawStatus("");
    setDrawError("");
    setDiagram(null);
  }, [params.resetKey]);

  useEffect(() => {
    return () => {
      drawAbortRef.current?.abort();
    };
  }, []);

  const stopDraw = () => {
    drawAbortRef.current?.abort();
    drawAbortRef.current = null;
  };

  const drawDiagram = async () => {
    if (params.enabled === false || drawing || params.sending) return;
    const controller = new AbortController();
    drawAbortRef.current = controller;
    setDrawing(true);
    setDrawError("");
    setDrawStatus("正在构思图解…");
    try {
      const outcome = await generateDiagramWithCheck({
        prompt: DEFAULT_EXPLAIN_DIAGRAM_PROMPT,
        bookId: params.bookId,
        bookTitle: params.bookTitle,
        selection: params.selection,
        explanation: params.getExplanation(),
        allowFuture: params.allowFuture,
        signal: controller.signal,
        onStatus: setDrawStatus,
      });
      setDiagram(outcome.script);
      if (!diagramNodeIdRef.current) {
        diagramNodeIdRef.current = `diagram-${crypto.randomUUID()}`;
      }
      emitBookdesk("bookdesk:add-diagram-card", {
        nodeId: diagramNodeIdRef.current,
        script: outcome.script,
        title: outcome.script.title,
        bookId: params.bookId,
        quote: params.selection,
        source: params.source,
        ...(params.location !== undefined ? { location: params.location } : {}),
        allowFuture: params.allowFuture,
        repaired: outcome.repaired,
      });
    } catch (err) {
      if (!isDiagramCancelled(err)) {
        setDrawError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (drawAbortRef.current === controller) drawAbortRef.current = null;
      setDrawing(false);
      setDrawStatus("");
    }
  };

  return { drawing, drawStatus, drawError, diagram, stopDraw, drawDiagram };
}
