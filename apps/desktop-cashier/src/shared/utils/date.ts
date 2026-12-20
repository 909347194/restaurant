/** 时间展示与转换工具（收银台按本机时区展示，接口传 ISO 8601） */
import { beijingBizDate } from "@restaurant/shared";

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

/**
 * 今日业务日 YYYY-MM-DD（北京时区）。与后端报表/日结的 beijingBizDate 同源，
 * 门店机器非 +08:00 时也不会与「今日营收」口径错位（D10 口径同源）。
 */
export function todayIsoDate(now: Date = new Date()): string {
  return beijingBizDate(now);
}

/**
 * 近 N 天区间（含今天），按北京业务日推进。
 * 用 UTC 正午做锚点加减天数，规避本机时区夏令时/偏移导致的跨日漂移。
 */
export function recentDateRange(days: number, now: Date = new Date()): { startDate: string; endDate: string } {
  const end = beijingBizDate(now);
  const shifted = new Date(now.getTime() + 8 * 3_600_000);
  // 北京日历日映射到 UTC 中午作锚点（beijingBizDate 内部会再 +8h，此处不再重复加）
  const anchor = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), 12);
  const start = new Date(anchor - (days - 1) * 86_400_000);
  return { startDate: beijingBizDate(start), endDate: end };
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
