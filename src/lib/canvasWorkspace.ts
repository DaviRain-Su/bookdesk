export type WorkspaceTab = "reading" | "card" | "companion" | null;
export type CompanionKind = "ask" | "chat" | "image";
export type WorkspaceSaveStatus = "saved" | "dirty" | "saving" | "error";
export interface WorkspaceChrome {
  status: WorkspaceSaveStatus;
  pages: { id: string; name: string }[];
  currentPageId: string;
}

export const WORKSPACE_SIDEBAR_WIDTH = 252;
export const WORKSPACE_MIN_CANVAS = 400;
export const WORKSPACE_MIN_PANEL = 320;
export const WORKSPACE_MAX_PANEL = 620;

export function workspaceLayout(width: number, sidebarOpen: boolean, panelOpen: boolean, requested?: number | null) {
  const viewport = Number.isFinite(width) && width > 0 ? width : 1440;
  const sidebarWidth = sidebarOpen && viewport >= 1400 ? WORKSPACE_SIDEBAR_WIDTH : 0;
  const available = viewport - sidebarWidth;
  const preferred = viewport < 1200 ? 400 : viewport < 1400 ? 440 : 460;
  const maximum = Math.min(WORKSPACE_MAX_PANEL, Math.max(WORKSPACE_MIN_PANEL, available - WORKSPACE_MIN_CANVAS));
  const panelWidth = Math.min(maximum, Math.max(WORKSPACE_MIN_PANEL,
    typeof requested === "number" && Number.isFinite(requested) ? requested : preferred));
  const canvasWidth = available - (panelOpen ? panelWidth : 0);
  return { panelWidth, maxPanelWidth: maximum, sidebarWidth, canvasWidth, compactTools: canvasWidth < 640 };
}

export function labConversationKey(boardId: string, shapeId: string, bookId: string) {
  return `lab:${boardId}:${shapeId}:${bookId}`;
}
