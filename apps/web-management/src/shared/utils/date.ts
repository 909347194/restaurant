/**
 * 管理端日期 / 时间工具：前后端统一按北京时间（Asia/Shanghai）切自然日与展示时间，
 * 避免浏览器 / 设备时区不在东八区时，展示日期与业务归属日错开一天。
 * 后端 report / 考勤 / 日结均按北京自然日切分，口径必须一致。
 */
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const BEIJING_TZ = "Asia/Shanghai";

/** 把时间点格式化为北京时区的 YYYY-MM-DD。 */
export function isoDate(d: Date): string {
  const bj = new Date(d.getTime() + BEIJING_OFFSET_MS);
  return `${bj.getUTCFullYear()}-${String(bj.getUTCMonth() + 1).padStart(2, '0')}-${String(bj.getUTCDate()).padStart(2, '0')}`;
}

/** 北京时区的今天。 */
export function todayISO(): string {
  return isoDate(new Date());
}

/** 近 N 天（含今天）的起始日期，N=30 表示今天往前 29 天。 */
export function lastNDaysISO(days: number, from: Date = new Date()): string {
  return isoDate(new Date(from.getTime() - (days - 1) * DAY_MS));
}

export type DateInput = string | number | Date | null | undefined;

function toValidDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 显式按 Asia/Shanghai 取年月日时分秒（不依赖浏览器时区，也不依赖 locale 排版分寸） */
function beijingParts(d: Date): Record<"year" | "month" | "day" | "hour" | "minute" | "second", string> {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BEIJING_TZ,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(d);
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? "00";
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    hour: pick("hour") === "24" ? "00" : pick("hour"),
    minute: pick("minute"),
    second: pick("second"),
  };
}

/**
 * 北京时间「YYYY-MM-DD HH:mm」（`withSeconds` 时带秒）。空值 / 非法时间返回「—」。
 * 管理端展示接口返回的 ISO 时间统一走这里，不要直接 `new Date(...).toLocaleString()`。
 */
export function formatBeijingDateTime(
  value: DateInput,
  options: { withSeconds?: boolean } = {},
): string {
  const d = toValidDate(value);
  if (!d) return "—";
  const p = beijingParts(d);
  const base = `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  return options.withSeconds ? `${base}:${p.second}` : base;
}

/** 北京时间「HH:mm」。空值 / 非法时间返回「—」。 */
export function formatBeijingTime(value: DateInput): string {
  const d = toValidDate(value);
  if (!d) return "—";
  const p = beijingParts(d);
  return `${p.hour}:${p.minute}`;
}
/** 北京挂钟时间 → `<input type="datetime-local">` 的值（YYYY-MM-DDTHH:mm） */
export function toBeijingInput(value: DateInput): string {
  const d = toValidDate(value);
  if (!d) return "";
  const p = beijingParts(d);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/**
 * `<input type="datetime-local">` 的值（北京挂钟时间）→ Date：显式按 +08:00 解析，
 * 不交给 `new Date("YYYY-MM-DDTHH:mm")` 按浏览器本地时区猜。
 */
export function parseBeijingInput(value: string): Date {
  const withSeconds = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? `${value}:00` : value;
  return new Date(`${withSeconds}+08:00`);
}
