import type { ImportedNote } from "../mygo";
import type { BookLocation, Highlight } from "../types";
import type { DiagramBookRef, DiagramScript } from "./diagram";
import type { RevealTarget } from "./reveal";
import type { ShareCardRequest } from "./share";
import type { AskRequest } from "./useAskSession";
import type { LookupRequest } from "../components/LookupPanel";
import type { DiagramPreviewRequest } from "../components/diagram/DiagramLightbox";

export interface BoardCardSummaryPayload {
  id: string;
  title: string;
  quote: string;
  body: string;
  source: string;
  bookId: string;
}

export interface BookdeskEventMap {
  "bookdesk:fit-view": void;
  "bookdesk:add-text-card": void;
  "bookdesk:add-section": void;
  "bookdesk:highlights-changed": void;

  "bookdesk:retry-board-save": { id: string };
  "bookdesk:board-books": { bookIds: string[] };
  "bookdesk:active-book": { bookId: string | null };
  "bookdesk:book-updated": {
    bookId: string;
    title: string;
    author: string | null;
  };
  "bookdesk:add-book": {
    bookId: string;
    title: string;
    author?: string | null;
    reveal?: RevealTarget;
  };
  "bookdesk:add-image-card": {
    relPath: string;
    caption?: string;
    boardId?: string;
  };
  "bookdesk:add-quote-card": {
    bookId: string;
    bookTitle?: string;
    quote: string;
    source: string;
    location: BookLocation | null;
    title?: string;
    body?: string;
  };
  "bookdesk:add-ai-card": {
    bookId: string;
    bookTitle?: string;
    quote: string;
    source: string;
    location: BookLocation;
    mode: "ask" | "explain" | "translate";
    answer: string;
  };
  "bookdesk:add-note-cards": {
    notes: ImportedNote[];
    skipped: number;
  };
  "bookdesk:add-character": {
    bookId: string;
    bookTitle?: string;
    name: string;
    description?: string;
    openChat?: boolean;
  };
  "bookdesk:add-diagram-card": {
    nodeId?: string;
    boardId?: string;
    script: DiagramScript;
    title?: string;
    prompt?: string;
    quote?: string;
    source?: string;
    bookId?: string | null;
    sourceBooks?: DiagramBookRef[];
    sourceCardIds?: string[];
    location?: BookLocation | null;
    allowFuture?: boolean;
    repaired?: boolean;
  };
  "bookdesk:layout-diagram-on-board": {
    boardId?: string;
    script: DiagramScript;
    anchorNodeId?: string;
    bookId?: string | null;
    source?: string;
    quoteLocation?: BookLocation | null;
    sourceCardIds?: string[];
  };
  "bookdesk:query-board-cards": {
    onReply: (payload: {
      selected: BoardCardSummaryPayload[];
      all: BoardCardSummaryPayload[];
    }) => void;
  };
  "bookdesk:update-node": {
    nodeId: string;
    patch: Record<string, unknown>;
  };
  "bookdesk:delete-node": {
    nodeId: string;
  };

  "bookdesk:toast": {
    message: string;
    kind?: "info" | "error";
  };
  "bookdesk:quote-card-added": {
    bookId: string | null;
  };
  "bookdesk:note-cards-added": {
    added: number;
    skipped: number;
  };
  "bookdesk:diagram-card-added": {
    bookId: string | null;
    updated?: boolean;
  };
  "bookdesk:diagram-board-laid": {
    count: number;
    edges: number;
  };
  "bookdesk:preview-diagram": DiagramPreviewRequest;

  "bookdesk:open-reader": {
    bookId: string;
    cfi?: string | null;
  };
  "bookdesk:book-progress": {
    nodeId?: string;
    bookId: string;
    cfi: string;
    spineIndex?: number;
    percent?: number;
    chapter?: string;
    fromCardSync?: boolean;
  };
  "bookdesk:sync-position": {
    bookId: string;
    cfi: string;
  };
  "bookdesk:find-in-book": {
    nodeId: string;
  };
  "bookdesk:open-quote-location": {
    bookId: string;
    quote?: string;
    location: BookLocation;
  };
  "bookdesk:reveal-location": RevealTarget;

  "bookdesk:highlight-created": {
    bookId: string;
    id: string;
    cfi: string;
    text: string;
    color: string;
    highlight?: Highlight;
  };
  "bookdesk:highlight-color-changed": {
    bookId: string;
    id: string;
    color: string;
  };
  "bookdesk:highlight-comment-changed": {
    id: string;
    comment: string | null;
  };
  "bookdesk:highlight-deleted": {
    id: string;
  };

  "bookdesk:open-chat": {
    characterId: string | null;
    bookId: string;
    bookTitle?: string;
    name: string;
    description: string;
    sessionKey?: string;
    isCopy?: boolean;
  };
  "bookdesk:ask-selection": AskRequest;
  "bookdesk:lookup-word": LookupRequest;
  "bookdesk:share-card": ShareCardRequest;
  "bookdesk:export-book": {
    bookId: string;
  };
}

export function emitBookdesk<K extends keyof BookdeskEventMap>(
  ...args: BookdeskEventMap[K] extends void
    ? [type: K]
    : [type: K, detail: BookdeskEventMap[K]]
): void {
  const [type, detail] = args;
  window.dispatchEvent(
    detail === undefined ? new CustomEvent(type) : new CustomEvent(type, { detail }),
  );
}

export function onBookdesk<K extends keyof BookdeskEventMap>(
  type: K,
  handler: (detail: BookdeskEventMap[K]) => void,
): () => void {
  const listener = (event: Event) => {
    handler((event as CustomEvent<BookdeskEventMap[K]>).detail);
  };
  window.addEventListener(type, listener);
  return () => window.removeEventListener(type, listener);
}
