/**
 * 当前前台正在查看的顾客会话 ID（仅进程内内存）。
 * 推送到达时据此判断：正在看这桌 → 不弹横幅/不响铃，消息流实时更新并自动标已读。
 */
let activeSessionId: string | null = null;

export function setActiveGuestChatSession(sessionId: string | null): void {
  activeSessionId = sessionId;
}

export function getActiveGuestChatSession(): string | null {
  return activeSessionId;
}