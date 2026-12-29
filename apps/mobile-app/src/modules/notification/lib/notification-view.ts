/**
 * 通知展示的纯函数（不依赖 React Native / lucide，node vitest 可直接测）。
 * - 时间：刚刚 / N 分钟前 / 今天 HH:mm / 昨天 HH:mm / MM-DD HH:mm；
 * - 分组：今天 / 昨天 / 更早（只保留非空分组，组内保持服务端时间倒序）；
 * - 深链：只认白名单内的 App 路由，服务端多下发/写错的路由一律不跳；
 * - 已读：乐观更新的纯变换（点已读瞬间改缓存，接口成功与否再由 invalidate 校正）。
 */
import type { NotificationItem, NotificationList, NotificationType } from "@restaurant/shared";

/** 通知类型 → 图标语义键（页面把它映射到具体 Lucide 组件） */
export type NotificationIconKey = "schedule" | "attendance" | "review" | "announcement" | "chat";

export const NOTIFICATION_ICON_KEY: Record<NotificationType, NotificationIconKey> = {
  SCHEDULE_CHANGED: "schedule",
  ATTENDANCE_PATCHED: "attendance",
  ATTENDANCE_REVIEWED: "review",
  ANNOUNCEMENT_PUBLISHED: "announcement",
  GUEST_CHAT_WAITING: "chat",
};

/** App 内可跳转的静态白名单路由（与 app/(app) 下真实存在的页面一一对应） */
export const NOTIFICATION_ROUTE_WHITELIST = ["/schedule", "/attendance", "/announcements"] as const;

/** 顾客接待单桌对话页：/guest-chat/<sessionId>（sessionId 仅允许安全字符，杜绝路径注入） */
const GUEST_CHAT_ROUTE_RE = /^\/guest-chat\/([A-Za-z0-9-]{8,64})$/;
/** 门店咨询对话页：/guest-chat-inquiry/<threadId>（独立路由，固定以 INQUIRY 通道打开） */
const STORE_INQUIRY_ROUTE_RE = /^\/guest-chat-inquiry\/([A-Za-z0-9-]{8,64})$/;

export function resolveNotificationRoute(data: Record<string, unknown> | undefined): string | null {
  const route = typeof data?.route === "string" ? data.route : null;
  if (!route) return null;
  if ((NOTIFICATION_ROUTE_WHITELIST as readonly string[]).includes(route)) return route;
  if (GUEST_CHAT_ROUTE_RE.test(route)) return route;
  if (STORE_INQUIRY_ROUTE_RE.test(route)) return route;
  return null;
}

/** 从 GUEST_CHAT_WAITING 推送 data 中解析目标会话 ID（用于当前会话去重与跳转） */
export function resolveGuestChatSessionIdFromPush(
  data: Record<string, unknown> | undefined,
): string | null {
  if (!data || data.type !== "GUEST_CHAT_WAITING") return null;
  const sessionId = typeof data.sessionId === "string" ? data.sessionId : null;
  if (sessionId && /^[A-Za-z0-9-]{8,64}$/.test(sessionId)) return sessionId;
  const route = typeof data.route === "string" ? data.route : "";
  const match = GUEST_CHAT_ROUTE_RE.exec(route) ?? STORE_INQUIRY_ROUTE_RE.exec(route);
  return match ? (match[1] ?? null) : null;
}

/** 未读角标文本：0 → 不显示；>99 → 99+ */
export function unreadBadgeText(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  return count > 99 ? "99+" : String(Math.floor(count));
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** 按设备本地时区格式化通知时间（站内列表的「阅读时刻」语义，不需要东八区口径） */
export function formatNotificationTime(iso: string, nowMs: number): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date(nowMs);
  const diffMs = nowMs - date.getTime();
  if (diffMs >= 0 && diffMs < 60_000) return "刚刚";
  if (diffMs >= 0 && diffMs < 60 * 60_000) return `${Math.floor(diffMs / 60_000)} 分钟前`;

  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (sameLocalDay(date, now)) return `今天 ${hm}`;
  const yesterday = new Date(nowMs);
  yesterday.setDate(now.getDate() - 1);
  if (sameLocalDay(date, yesterday)) return `昨天 ${hm}`;
  const md = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hm}`;
  return date.getFullYear() === now.getFullYear() ? md : `${date.getFullYear()}-${md}`;
}

export interface NotificationSection {
  label: "今天" | "昨天" | "更早";
  items: NotificationItem[];
}

/** 按本地自然日分成 今天 / 昨天 / 更早 三段，空段不返回；组内保持原有顺序（时间倒序） */
export function groupNotificationsByDay(
  items: readonly NotificationItem[],
  nowMs: number,
): NotificationSection[] {
  const now = new Date(nowMs);
  const yesterday = new Date(nowMs);
  yesterday.setDate(now.getDate() - 1);
  const today: NotificationItem[] = [];
  const past: NotificationItem[] = [];
  const older: NotificationItem[] = [];
  for (const item of items) {
    const date = new Date(item.createdAt);
    if (Number.isNaN(date.getTime())) {
      older.push(item);
    } else if (sameLocalDay(date, now)) {
      today.push(item);
    } else if (sameLocalDay(date, yesterday)) {
      past.push(item);
    } else {
      older.push(item);
    }
  }
  const sections: NotificationSection[] = [];
  if (today.length > 0) sections.push({ label: "今天", items: today });
  if (past.length > 0) sections.push({ label: "昨天", items: past });
  if (older.length > 0) sections.push({ label: "更早", items: older });
  return sections;
}

/** 乐观更新：单条标已读（已读或不存在原样返回；未读数减 1 且不小于 0） */
export function applyMarkRead(list: NotificationList, id: string, readAtIso: string): NotificationList {
  let changed = false;
  const items = list.items.map((item) => {
    if (item.id !== id || item.readAt !== null) return item;
    changed = true;
    return { ...item, readAt: readAtIso };
  });
  if (!changed) return list;
  return { items, unreadCount: Math.max(0, list.unreadCount - 1) };
}

/** 乐观更新：全部标已读 */
export function applyMarkAllRead(list: NotificationList, readAtIso: string): NotificationList {
  if (list.unreadCount === 0 && list.items.every((item) => item.readAt !== null)) return list;
  return {
    items: list.items.map((item) => (item.readAt === null ? { ...item, readAt: readAtIso } : item)),
    unreadCount: 0,
  };
}
