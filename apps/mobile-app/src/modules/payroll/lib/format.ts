/** 工资条展示用的纯函数（月份换算 / 月份标题 / 发放时间），无原生依赖，便于单测。 */

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** 本地（东八区）当前月 YYYY-MM；与服务端 currentPayrollMonth 同口径 */
export function currentMonth(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** 月份平移：shiftMonth("2026-01", -1) → "2025-12" */
export function shiftMonth(month: string, delta: number): string {
  if (!MONTH_RE.test(month)) return currentMonth();
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1 + delta;
  const date = new Date(year, index, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

/** 月份标题："2026-12" → "2026年12月" */
export function formatMonthTitle(month: string): string {
  if (!MONTH_RE.test(month)) return month;
  return `${month.slice(0, 4)}年${Number(month.slice(5, 7))}月`;
}

/** 月份短标题（翻月箭头下的辅助文案）："12月" */
export function formatMonthShort(month: string): string {
  if (!MONTH_RE.test(month)) return month;
  return `${Number(month.slice(5, 7))}月`;
}

/** 发放时间：`12月10日 10:24`；缺值时返回 null 由 UI 决定兜底文案 */
export function formatPaidAt(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 金额（不带货币符号，主数字用；千分位 + 两位小数） */
export function formatAmount(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return safe.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 扣款行展示：始终带负号（金额本身非负） */
export function formatDeduction(value: number): string {
  return `-${formatAmount(Math.abs(value))}`;
}
