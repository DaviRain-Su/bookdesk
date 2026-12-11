import { emitBookdesk } from "../../lib/events";

export function updateNode(nodeId: string, patch: Record<string, unknown>) {
  emitBookdesk("bookdesk:update-node", { nodeId, patch });
}

export function deleteNode(nodeId: string) {
  emitBookdesk("bookdesk:delete-node", { nodeId });
}
