import type { Announcement, AnnouncementScopeType } from "@restaurant/shared";

/** 公告展示用纯函数：时间窗文案 / 剩余时效提示 / 署名 / 范围，无原生依赖便于单测。 */

/** 时间窗短文案：`12月21日 09:30–13:30`（同一天时后半段省略日期） */
export function formatWindow(startIso: string, endIso: string): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = (d: Date) => `${d.getMonth() + 1}月${d.getDate()}日`;
  const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate();
  return sameDay
    ? `${day(start)} ${hm(start)}–${hm(end)}`
    : `${day(start)} ${hm(start)} → ${day(end)} ${hm(end)}`;
}

/** 单个时刻短文案：`12月21日 14:30`（发布时刻 / 撤回时刻） */
export function formatMoment(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 悬浮条右侧的时效提示：不到 1 小时显示分钟，否则显示小时；已过期返回空串 */
export function remainingHint(endIso: string, now: number = Date.now()): string {
  const end = new Date(endIso).getTime();
  if (Number.isNaN(end)) return "";
  const diff = end - now;
  if (diff <= 0) return "";
  const minutes = Math.ceil(diff / 60_000);
  if (minutes < 60) return `${minutes}分钟后结束`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}小时后结束`;
  return `${Math.floor(hours / 24)}天后结束`;
}

/**
 * 署名：`姓名 · 发布时身份快照`（如 `王强 · 武汉光谷店 · 店长`、`张三 · 总部 · 超级管理员`）。
 * 身份是发布时快照，之后调岗/改名不改历史公告。
 */
export function signatureText(
  item: Pick<Announcement, "createdByName" | "createdByTitle">,
): string {
  const name = item.createdByName?.trim() || "管理后台";
  const title = item.createdByTitle?.trim();
  return title ? `${name} · ${title}` : name;
}

/** 范围文案：ALL → 全部门店；STORES → 门店名列表（超过 3 家折叠为「A、B、C 等 N 家」） */
export function scopeText(item: {
  scopeType: AnnouncementScopeType;
  stores: readonly { id: string; name: string }[];
}): string {
  if (item.scopeType === "ALL") return "全部门店";
  const names = item.stores.map((store) => store.name);
  if (names.length === 0) return "指定门店";
  if (names.length <= 3) return names.join("、");
  return `${names.slice(0, 3).join("、")} 等 ${names.length} 家门店`;
}

/** 公告状态标签（与服务端 AnnouncementStatus 对齐；App 只读展示） */
export const ANNOUNCEMENT_TAG: Record<string, { label: string; className: string }> = {
  ACTIVE: { label: "展示中", className: "bg-primary/10 text-primary" },
  SCHEDULED: { label: "未开始", className: "bg-info/10 text-info" },
  EXPIRED: { label: "已过期", className: "bg-muted text-muted-foreground" },
  REVOKED: { label: "已撤回", className: "bg-muted text-muted-foreground" },
};

/** 可撤回的状态：生效中 / 未开始（已过期或已撤回不需要再撤） */
export function canRevokeAnnouncement(item: Pick<Announcement, "status">): boolean {
  return item.status === "ACTIVE" || item.status === "SCHEDULED";
}

/** 发布有效时长选项（App 端发布 = 立即生效 + 有效期；精细的定时起止在 Web 管理端设置） */
export const PUBLISH_DURATION_OPTIONS = [
  { key: "2h", label: "2 小时", hours: 2 },
  { key: "8h", label: "8 小时", hours: 8 },
  { key: "1d", label: "1 天", hours: 24 },
  { key: "3d", label: "3 天", hours: 72 },
  { key: "7d", label: "7 天", hours: 168 },
] as const;

export type PublishDurationKey = (typeof PUBLISH_DURATION_OPTIONS)[number]["key"];

/** 由「现在 + 有效时长」算出发布窗口（立即生效） */
export function resolvePublishWindow(
  durationKey: PublishDurationKey,
  now: Date = new Date(),
): { startAt: string; endAt: string } {
  const option =
    PUBLISH_DURATION_OPTIONS.find((item) => item.key === durationKey) ??
    PUBLISH_DURATION_OPTIONS[2];
  const start = now.getTime();
  return {
    startAt: new Date(start).toISOString(),
    endAt: new Date(start + option.hours * 3_600_000).toISOString(),
  };
}

/**
 * 找出「本次新出现」的生效公告 id（保持原顺序）——悬浮条用它决定是否给一次轻触感。
 * 调用方维护已见集合：首次拉取只登记不提示（打开 App 不该被已有公告震一下），之后新增才提示。
 */
export function pickNewAnnouncementIds(
  seen: ReadonlySet<string>,
  items: readonly Pick<Announcement, "id">[],
): string[] {
  const fresh: string[] = [];
  for (const item of items) {
    if (!seen.has(item.id)) fresh.push(item.id);
  }
  return fresh;
}
