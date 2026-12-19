/**
 * 报表日期工具：前后端统一按北京时间（+08:00）切自然日，避免浏览器时区影响统计区间。
 * 后端 report.service.ts 同样按 +08:00 切分，口径必须一致。
 */
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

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
