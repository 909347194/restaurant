/** 公告展示用纯函数：时间窗文案 / 剩余时效提示，无原生依赖便于单测。 */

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

/** 公告状态标签（与服务端 AnnouncementStatus 对齐；App 只读） */
export const ANNOUNCEMENT_TAG: Record<string, { label: string; className: string }> = {
  ACTIVE: { label: "展示中", className: "bg-primary/10 text-primary" },
  SCHEDULED: { label: "未开始", className: "bg-info/10 text-info" },
  EXPIRED: { label: "已过期", className: "bg-muted text-muted-foreground" },
  REVOKED: { label: "已撤回", className: "bg-muted text-muted-foreground" },
};
