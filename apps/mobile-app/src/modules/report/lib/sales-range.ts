/**
 * 经营数据页的纯函数：区间快捷计算 + 金额/数量展示格式。
 *
 * 约定：
 * - 日期一律本地日历日 `YYYY-MM-DD`，不走 toISOString（会按 UTC 偏移串日）；
 * - 门店时区固定 Asia/Shanghai（中国无夏令时），手机时区跑了也不会算错"今天"；
 * - 后端区间上限 366 天、默认近 30 天，这里所有快捷项都远小于上限。
 */
export type RangeKey = "DAYS_7" | "DAYS_30" | "THIS_MONTH" | "LAST_MONTH";

export interface DateRange {
  startDate: string;
  endDate: string;
}

export const RANGE_OPTIONS: { key: RangeKey; label: string }[] = [
  { key: "DAYS_7", label: "近 7 天" },
  { key: "DAYS_30", label: "近 30 天" },
  { key: "THIS_MONTH", label: "本月" },
  { key: "LAST_MONTH", label: "上月" },
];

const STORE_TIME_ZONE = "Asia/Shanghai";

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** 门店时区的「今天」（用 formatToParts 取，避免把本地 Date 直接当门店时间） */
export function storeToday(now: Date = new Date()): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: STORE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const pick = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: pick("year"), month: pick("month"), day: pick("day") };
}

function toKey(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** 某年某月的天数（月份 1-12） */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 今天是当月第几天 → 近 N 天的起点（含今天，所以减 N-1 天） */
function shiftDays(base: { year: number; month: number; day: number }, deltaDays: number): string {
  const utc = Date.UTC(base.year, base.month - 1, base.day) + deltaDays * 86_400_000;
  const date = new Date(utc);
  return toKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** 快捷区间 → 具体起止日期 */
export function resolveRange(key: RangeKey, now: Date = new Date()): DateRange {
  const today = storeToday(now);
  const todayKey = toKey(today.year, today.month, today.day);

  switch (key) {
    case "DAYS_7":
      return { startDate: shiftDays(today, -6), endDate: todayKey };
    case "THIS_MONTH":
      return { startDate: toKey(today.year, today.month, 1), endDate: todayKey };
    case "LAST_MONTH": {
      const year = today.month === 1 ? today.year - 1 : today.year;
      const month = today.month === 1 ? 12 : today.month - 1;
      return {
        startDate: toKey(year, month, 1),
        endDate: toKey(year, month, daysInMonth(year, month)),
      };
    }
    case "DAYS_30":
    default:
      return { startDate: shiftDays(today, -29), endDate: todayKey };
  }
}

/**
 * 上一个等长区间（环比对照）：紧邻当前区间之前、天数完全相同。
 * 例：近 7 天 `12/15 - 12/21` → `12/08 - 12/14`；本月 1 号到今天 → 上月 1 号起同样天数。
 * 按 UTC 日历日换算，不受手机时区与夏令时影响（中国无夏令时，但仍沿用统一写法）。
 */
export function previousRange(range: DateRange): DateRange {
  const dayMs = 86_400_000;
  const start = Date.parse(`${range.startDate}T00:00:00Z`);
  const end = Date.parse(`${range.endDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return range;
  const span = Math.round((end - start) / dayMs) + 1;
  const prevEnd = new Date(start - dayMs);
  const prevStart = new Date(start - span * dayMs);
  const key = (date: Date) => date.toISOString().slice(0, 10);
  return { startDate: key(prevStart), endDate: key(prevEnd) };
}

/** `2026-12-21` → `12/21`；`2026-12` → `12 月`；`2026` → `2026 年`（趋势 X 轴用，越长越挤） */
export function trendLabel(label: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(label)) {
    const [, month, day] = label.split("-");
    return `${Number(month)}/${Number(day)}`;
  }
  if (/^\d{4}-\d{2}$/.test(label)) {
    const [, month] = label.split("-");
    return `${Number(month)} 月`;
  }
  if (/^\d{4}$/.test(label)) return `${label} 年`;
  return label;
}

/** 金额不带符号（主数字用）：两位小数 + 千分位，与工资条同一口径 */
export function amount(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return safe.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 坐标轴/卡片角标用的紧凑金额：1.2万 / 3.4k → 中文习惯用「万」 */
export function compactAmount(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  const abs = Math.abs(safe);
  if (abs >= 100_000_000) return `${(safe / 100_000_000).toFixed(1)}亿`;
  if (abs >= 10_000) return `${(safe / 10_000).toFixed(1)}万`;
  return String(Math.round(safe));
}

/** 数量（份/斤）：整数不带小数，非整数保留一位 */
export function quantity(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return Number.isInteger(safe) ? String(safe) : safe.toFixed(1);
}

/** 区间中文摘要：`12/21 - 12/27`，跨年时补年份 */
export function rangeText(range: DateRange): string {
  const short = (date: string) => {
    const [, month, day] = date.split("-");
    return `${Number(month)}/${Number(day)}`;
  };
  const crossYear = range.startDate.slice(0, 4) !== range.endDate.slice(0, 4);
  const start = crossYear ? range.startDate.replace(/-/g, "/") : short(range.startDate);
  return `${start} - ${short(range.endDate)}`;
}

/** 相邻区间的天数（趋势点很多时用来决定 X 轴标签抽稀步长） */
export function daysBetween(range: DateRange): number {
  const from = Date.parse(`${range.startDate}T00:00:00Z`);
  const to = Date.parse(`${range.endDate}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.round((to - from) / 86_400_000) + 1;
}
