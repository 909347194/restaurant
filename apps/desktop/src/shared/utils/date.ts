/** 时间展示与转换工具（收银台按本机时区展示，接口传 ISO 8601） */

export function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 2026-12-19 14:05 */
export function formatDateTime(value: string | number | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 14:05 */
export function formatTime(value: string | number | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 已用时（分钟）：开台到当前 */
export function elapsedMinutes(from: string, now: number = Date.now()): number {
  const start = new Date(from).getTime();
  if (Number.isNaN(start)) return 0;
  return Math.max(0, Math.floor((now - start) / 60_000));
}

/** 今日日期 YYYY-MM-DD（本地时区，报表接口口径） */
export function todayIsoDate(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** 近 N 天区间（含今天） */
export function recentDateRange(days: number, now: Date = new Date()): { startDate: string; endDate: string } {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(end.getTime() - (days - 1) * 86_400_000);
  return { startDate: todayIsoDate(start), endDate: todayIsoDate(end) };
}

/** datetime-local 输入值（YYYY-MM-DDTHH:mm） */
export function toDateTimeLocalValue(value: Date): string {
  return `${value.getFullYear()}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}T${pad2(value.getHours())}:${pad2(value.getMinutes())}`;
}

/** datetime-local 值转 ISO（本地时区解释） */
export function fromDateTimeLocalValue(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}
