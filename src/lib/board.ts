import type { Edge, Node, Viewport } from "@xyflow/react";

export const DEFAULT_VIEWPORT: Viewport = { x: 0, y: 0, zoom: 1 };

export interface BoardMeta {
  id: string;
  name: string;
}

export function parseViewport(json: string | null | undefined): Viewport {
  if (!json) return DEFAULT_VIEWPORT;
  try {
    const raw = JSON.parse(json) as Partial<Viewport>;
    if (typeof raw.x !== "number" || typeof raw.y !== "number" || typeof raw.zoom !== "number") {
      return DEFAULT_VIEWPORT;
    }
    return { x: raw.x, y: raw.y, zoom: raw.zoom };
  } catch {
    return DEFAULT_VIEWPORT;
  }
}

export function parseNodes(json: string | null | undefined): Node[] {
  if (!json) return [];
  try {
    const raw: unknown = JSON.parse(json);
    if (!Array.isArray(raw)) return [];
    const out: Node[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const n = item as Record<string, unknown>;
      if (typeof n.id !== "string") continue;
      const position = n.position as { x?: unknown; y?: unknown } | undefined;
      if (!position) continue;
      const type = typeof n.type === "string" ? n.type : "text";
      const zIndex =
        typeof n.zIndex === "number"
          ? n.zIndex
          : type === "section"
            ? -1
            : undefined;
      out.push({
        id: n.id,
        type,
        position: { x: Number(position.x) || 0, y: Number(position.y) || 0 },
        data: (n.data as Record<string, unknown>) ?? {},
        style: (n.style as Node["style"]) ?? undefined,
        ...(zIndex !== undefined ? { zIndex } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function parseEdges(json: string | null | undefined): Edge[] {
  if (!json) return [];
  try {
    const raw: unknown = JSON.parse(json);
    if (!Array.isArray(raw)) return [];
    const out: Edge[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const e = item as Record<string, unknown>;
      if (typeof e.id !== "string" || typeof e.source !== "string" || typeof e.target !== "string") {
        continue;
      }
      out.push({
        id: e.id,
        source: e.source,
        target: e.target,
        ...(typeof e.sourceHandle === "string" && e.sourceHandle
          ? { sourceHandle: e.sourceHandle }
          : {}),
        ...(typeof e.targetHandle === "string" && e.targetHandle
          ? { targetHandle: e.targetHandle }
          : {}),
        type: typeof e.type === "string" ? e.type : "default",
        ...(typeof e.label === "string" && e.label ? { label: e.label } : {}),
        ...(e.labelStyle && typeof e.labelStyle === "object"
          ? { labelStyle: e.labelStyle as Edge["labelStyle"] }
          : {}),
        ...(e.labelBgStyle && typeof e.labelBgStyle === "object"
          ? { labelBgStyle: e.labelBgStyle as Edge["labelBgStyle"] }
          : {}),
        ...(e.markerEnd ? { markerEnd: e.markerEnd as Edge["markerEnd"] } : {}),
        style: (e.style as Edge["style"]) ?? undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function persistedData(data: Record<string, unknown>): Record<string, unknown> {
  if (!("reveal" in data)) return data;
  const clean = { ...data };
  delete clean.reveal;
  return clean;
}

export function serializeNodes(nodes: Node[]): string {
  return JSON.stringify(
    nodes.map((n) => {
      let style = n.style;
      if (n.type === "section") {
        const cur = (n.style ?? {}) as { width?: number; height?: number };
        const width = Math.round(Number(n.width ?? n.measured?.width ?? cur.width ?? 520));
        const height = Math.round(Number(n.height ?? n.measured?.height ?? cur.height ?? 380));
        style = { ...cur, width, height };
      }
      return {
        id: n.id,
        type: n.type,
        position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
        data: persistedData(n.data),
        style,
        ...(n.type === "section" ? { zIndex: -1 } : {}),
      };
    }),
  );
}

export function serializeEdges(edges: Edge[]): string {
  return JSON.stringify(
    edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
      ...(e.targetHandle ? { targetHandle: e.targetHandle } : {}),
      type: e.type,
      ...(typeof e.label === "string" && e.label ? { label: e.label } : {}),
      ...(e.labelStyle ? { labelStyle: e.labelStyle } : {}),
      ...(e.labelBgStyle ? { labelBgStyle: e.labelBgStyle } : {}),
      ...(e.markerEnd ? { markerEnd: e.markerEnd } : {}),
      style: e.style,
    })),
  );
}
