/**
 * 日历纯函数（不引任何日历库）：排班页与排班管理页共用。
 *
 * 约定：
 * - 所有「日期」一律是本地日历日的 YYYY-MM-DD 字符串，不带时区；不经过 toISOString（会按 UTC 偏移串日）；
 * - 周一为一周第一天（国内习惯，日历表头 一 二 三 四 五 六 日）；
 * - 月视图固定 6 行 × 7 列 = 42 格，前后用相邻月份的日期补齐，翻月时格子数不跳动。
 */

export const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"] as const;

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** 本地日期 → YYYY-MM-DD */
export function toDateString(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 今天的本地日期字符串 */
export function todayString(now: Date = new Date()): string {
  return toDateString(now);
}

/** 当前月份键 YYYY-MM */
export function currentMonthKey(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
}

/** YYYY-MM-DD → 月份键 YYYY-MM */
export function monthKeyOf(date: string): string {
  return date.slice(0, 7);
}

/** 月份键平移：delta 为月数（-1 上月 / +1 下月） */
export function shiftMonth(monthKey: string, delta: number): string {
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  const date = new Date(year, month - 1 + delta, 1);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

/** 月份键 → 查询区间（当月 1 日 ~ 当月最后一天） */
export function monthRange(monthKey: string): { from: string; to: string } {
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  const lastDay = new Date(year, month, 0).getDate();
  return { from: `${monthKey}-01`, to: `${monthKey}-${pad2(lastDay)}` };
}

/** 月份标题：2026年12月 */
export function formatMonthTitle(monthKey: string): string {
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  return `${year}年${month}月`;
}

/** 日期标题：12月21日 周一 */
export function formatDayTitle(date: string): string {
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const weekday = weekdayIndex(date);
  return `${month}月${day}日 周${WEEKDAY_LABELS[weekday]}`;
}

/** 0=周一 … 6=周日 */
export function weekdayIndex(date: string): number {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const jsDay = new Date(year, month - 1, day).getDay(); // 0=周日
  return (jsDay + 6) % 7;
}

export interface CalendarCell {
  /** YYYY-MM-DD */
  date: string;
  /** 几号（1–31） */
  day: number;
  /** 是否属于当前展示的月份（false = 前后月补齐格，颜色减淡） */
  inMonth: boolean;
}

/** 月视图 42 格（周一开头，6 行），含前后月补齐日期 */
export function buildMonthGrid(monthKey: string): CalendarCell[] {
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  const first = new Date(year, month - 1, 1);
  const leading = (first.getDay() + 6) % 7; // 当月 1 号前面要补几格
  const start = new Date(year, month - 1, 1 - leading);
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cells.push({
      date: toDateString(date),
      day: date.getDate(),
      inMonth: date.getMonth() === month - 1,
    });
  }
  return cells;
}

/** 日期加减天数（返回 YYYY-MM-DD） */
export function addDays(date: string, delta: number): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  return toDateString(new Date(year, month - 1, day + delta));
}
