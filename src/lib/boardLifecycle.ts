import { emitBookdesk } from "./events";

// 删除成功后，编辑器卸载时不能再保存；失败则恢复并重试当前内存内容。
const deletedBoards = new Set<string>();
export const isBoardDeleted = (id: string) => deletedBoards.has(id);
export function markBoardDeleted(id: string) { deletedBoards.add(id); }
export function restoreBoardSaving(id: string) {
  deletedBoards.delete(id);
  emitBookdesk("bookdesk:retry-board-save", { id });
}
