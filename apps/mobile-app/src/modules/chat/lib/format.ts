import { ROLE_LABELS, isHqRole, type RoleCode } from "@restaurant/shared";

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

/** 总部职能角色的群聊短名（与用户口径一致：总部-超管 / 总部-财务 / 未来的总部-人事） */
const HQ_ROLE_SHORT: Partial<Record<RoleCode, string>> = {
  SUPER_ADMIN: "超管",
  FINANCE: "财务",
};

/** 多总部角色时取「高」的那个（正常一个账号只有一个总部角色，防御性兜底） */
const HQ_ROLE_PRIORITY: readonly RoleCode[] = ["SUPER_ADMIN", "FINANCE"];

/**
 * 群聊气泡里只给「总部职能部门」挂身份角标：`总部-超管` / `总部-财务`（未来新增总部角色如「人事」自动走 `总部-${ROLE_LABELS}`）。
 *
 * 门店侧的角色职称（店长 / 厨师长 / 经理 / 副厨师长 / 员工）一律不显示：
 * 同店同事天天在一个群里，每条消息都顶一个职称角标只是噪音（微信 / 飞书群聊也只标「外部」这类跨组织身份）。
 * 总部账号不绑定门店、来门店群是跨店身份，才值得用一个低干扰角标交代「谁在说话」。
 * 角标只认账号创建时就定下的角色（消息里服务端的 senderRoles 快照），不做任何动态推断。
 */
export function hqRoleBadge(roles: readonly string[] | undefined): string | null {
  if (!roles || roles.length === 0) return null;
  for (const role of HQ_ROLE_PRIORITY) {
    if (roles.includes(role)) return `总部-${HQ_ROLE_SHORT[role] ?? ROLE_LABELS[role]}`;
  }
  // 未来新增的总部职能角色（如「人事」）：按 ROLE_DEFINITIONS.domain === HQ 自动命中，这里不用再改
  const otherHq = roles.find((role) => isHqRole(role));
  return otherHq ? `总部-${ROLE_LABELS[otherHq as RoleCode] ?? otherHq}` : null;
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
