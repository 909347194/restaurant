import { ROLE_LABELS, type RoleCode } from "@restaurant/shared";

/** 聊天时间线：今天只显示 HH:mm，昨天加「昨天」，更早带月日（参考微信聊天时间分隔） */
export function formatChatTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.toDateString() === now.toDateString()) return hm;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${hm}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
}

/** 两条消息间隔超过 5 分钟才插入时间分隔，避免对讲机式短句刷屏 */
export function needsTimeDivider(prevIso: string | null, currentIso: string): boolean {
  if (!prevIso) return true;
  const prev = new Date(prevIso).getTime();
  const current = new Date(currentIso).getTime();
  if (Number.isNaN(prev) || Number.isNaN(current)) return false;
  return current - prev > 5 * 60_000;
}

/** 角色展示优先级：管理层优先，避免多角色员工被标成「员工」 */
const ROLE_PRIORITY: readonly RoleCode[] = [
  "SUPER_ADMIN",
  "FINANCE",
  "STORE_MANAGER",
  "HEAD_CHEF",
  "DEPUTY_HEAD_CHEF",
  "MANAGER",
  "STAFF",
];

/** 取最「高」的一个角色标签用于气泡姓名旁的身份角标 */
export function primaryRoleLabel(roles: readonly string[] | undefined): string | null {
  if (!roles || roles.length === 0) return null;
  for (const role of ROLE_PRIORITY) {
    if (roles.includes(role)) return ROLE_LABELS[role];
  }
  return null;
}

/** 生成幂等 clientMsgId（>= 8 位；不依赖 crypto.randomUUID，兼容 Hermes 老环境） */
export function newClientMsgId(): string {
  const rand = () => Math.random().toString(36).slice(2, 10);
  return `m-${Date.now().toString(36)}-${rand()}${rand()}`;
}

/** 未读角标文案：0 不显示（null），超过 99 显示 99+（Tab 角标宽度有限，三位数会撑破） */
export function unreadBadgeText(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  const rounded = Math.floor(count);
  if (rounded <= 0) return null;
  return rounded > 99 ? "99+" : String(rounded);
}
