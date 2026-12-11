export interface BoardSnapshot {
  nodesJson: string;
  edgesJson: string;
}

export interface BoardHistory {
  record: (next: BoardSnapshot) => boolean;
  undo: () => BoardSnapshot | null;
  redo: () => BoardSnapshot | null;
  canUndo: () => boolean;
  canRedo: () => boolean;
}

function sameSnapshot(a: BoardSnapshot, b: BoardSnapshot): boolean {
  return a.nodesJson === b.nodesJson && a.edgesJson === b.edgesJson;
}

/** 维护有界画布历史栈，仅存序列化后的节点与连线快照。 */
export function createBoardHistory(initial: BoardSnapshot, limit = 50): BoardHistory {
  const past: BoardSnapshot[] = [];
  const future: BoardSnapshot[] = [];
  let present: BoardSnapshot = initial;

  return {
    record(next) {
      if (sameSnapshot(present, next)) return false;
      past.push(present);
      if (past.length > limit) past.shift();
      present = next;
      future.length = 0;
      return true;
    },
    undo() {
      const prev = past.pop();
      if (!prev) return null;
      future.push(present);
      present = prev;
      return prev;
    },
    redo() {
      const next = future.pop();
      if (!next) return null;
      past.push(present);
      present = next;
      return next;
    },
    canUndo() {
      return past.length > 0;
    },
    canRedo() {
      return future.length > 0;
    },
  };
}
