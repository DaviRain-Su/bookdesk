/** 角色对话的会话键带上阅读位置和是否允许后文，避免翻回去还接着后文那一轮。 */
export function chatSessionKey(
  base: string,
  spineIndex: number,
  allowFuture: boolean,
): string {
  const spine = Number.isFinite(spineIndex) ? Math.max(0, Math.floor(spineIndex)) : 0;
  const root = base.trim() || "session";
  return `${root}\x1f${spine}\x1f${allowFuture ? "future" : "here"}`;
}
