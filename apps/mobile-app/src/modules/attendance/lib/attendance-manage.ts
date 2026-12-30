import type { AttendanceBoardRow } from "@restaurant/shared";

/**
 * 考勤管理页（店长视角）的纯函数：区间快捷、时间换算、工时文案、看板分组与补卡资格。
 *
 * 约定：
 * - 日期一律是门店时区（Asia/Shanghai，无夏令时）的本地日历日 `YYYY-MM-DD`，不走 toISOString 推日期；
 * - 后台区间上限 62 天，这里的快捷项（近 7 / 近 14 / 本月 / 上月）都远小于上限；
 * - 补卡时间在端上按「日历日 + HH:mm」录入，转成带 +08:00 偏移的 ISO 再提交，由服务端做最终校验。
 */
export type ManageRangeKey = "TODAY" | "DAYS_7" | "DAYS_14" | "THIS_MONTH" | "LAST_MONTH";

/**
 * 区间快捷（一行五格，标签保持短词：手机上 375 宽也放得下）。
 * 「今天」放第一个——店长每天最高频的问题就是「现在谁到了、谁缺卡」。
 */
export const MANAGE_RANGE_OPTIONS: readonly { key: ManageRangeKey; label: string }[] = [
  { key: "TODAY", label: "今天" },
  { key: "DAYS_7", label: "近7天" },
  { key: "DAYS_14", label: "近14天" },
  { key: "THIS_MONTH", label: "本月" },
  { key: "LAST_MONTH", label: "上月" },
];

/** 打开页面默认看近 7 天（有工时、有历史，比只看今天有信息量）；随时可切「今天」 */
export const DEFAULT_MANAGE_RANGE: ManageRangeKey = "DAYS_7";

const STORE_TIME_ZONE = "Asia/Shanghai";
const HM_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

interface DayParts {
  year: number;
  month: number;
  day: number;
}

/** 门店时区的「今天」（用 formatToParts 取，避免把手机本地 Date 直接当门店时间） */
function storeToday(now: Date): DayParts {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: STORE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { year: pick("year"), month: pick("month"), day: pick("day") };
}

function toKey(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** 月份 1-12 的天数 */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 以 base 为基准平移 deltaDays 天（含 base 自身为 0） */
function shiftDays(base: DayParts, deltaDays: number): string {
  const utc = Date.UTC(base.year, base.month - 1, base.day) + deltaDays * 86_400_000;
  const date = new Date(utc);
  return toKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** 快捷区间 → 起止日期（近 N 天含今天） */
export function resolveManageRange(
  key: ManageRangeKey,
  now: Date = new Date(),
): { from: string; to: string } {
  const today = storeToday(now);
  const todayKey = toKey(today.year, today.month, today.day);
  switch (key) {
    case "TODAY":
      return { from: todayKey, to: todayKey };
    case "DAYS_7":
      return { from: shiftDays(today, -6), to: todayKey };
    case "DAYS_14":
      return { from: shiftDays(today, -13), to: todayKey };
    case "THIS_MONTH":
      return {
        from: toKey(today.year, today.month, 1),
        to: toKey(today.year, today.month, daysInMonth(today.year, today.month)),
      };
    case "LAST_MONTH": {
      const year = today.month === 1 ? today.year - 1 : today.year;
      const month = today.month === 1 ? 12 : today.month - 1;
      return { from: toKey(year, month, 1), to: toKey(year, month, daysInMonth(year, month)) };
    }
  }
}

/** 班次时间分钟串（服务端可能给 "09:30" 或带秒）→ 统一成 HH:mm */
export function normalizeHm(text: string | null | undefined): string {
  if (!text) return "";
  const trimmed = text.trim();
  return trimmed.length >= 5 ? trimmed.slice(0, 5) : trimmed;
}

/** 是否合法的 HH:mm（00:00–23:59） */
export function isValidHm(text: string): boolean {
  return HM_PATTERN.test(text.trim());
}

/**
 * 「门店日历日 + HH:mm」→ 带 +08:00 偏移的 ISO 时间串；任一格式不对返回 null。
 * 额外回读一次门店时区日期，拦住 2026-02-31 这种会被 Date 静默规整成 3 月的假日期。
 */
export function toStoreInstant(workDate: string, hm: string): string | null {
  const date = workDate.trim();
  const time = hm.trim();
  if (!DATE_PATTERN.test(date) || !HM_PATTERN.test(time)) return null;
  const parsed = new Date(`${date}T${time}:00+08:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  const check = new Intl.DateTimeFormat("en-CA", {
    timeZone: STORE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(parsed);
  return check === date ? parsed.toISOString() : null;
}

/** ISO 时间 → 门店时区的 HH:mm；空值/非法值返回「—」 */
export function formatClock(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: STORE_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

/** 工时分钟数 → 中文文案：「7 小时」「23 小时 40 分」「45 分钟」「0 分钟」 */
export function workedDurationText(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "0 分钟";
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours === 0) return `${rest} 分钟`;
  if (rest === 0) return `${hours} 小时`;
  return `${hours} 小时 ${rest} 分`;
}

/** 看板行里这一格的班次区间文案：休息 / 上班时间 / 默认上班兜底 */
export function shiftRangeText(row: AttendanceBoardRow): string {
  if (row.shiftCode === "REST_FULL") return "休息（全天）";
  const start = normalizeHm(row.scheduleStartTime);
  const end = normalizeHm(row.scheduleEndTime);
  const range = start && end ? `${start}–${end}` : "";
  if (row.shiftCode === "REST_AM") return range ? `休上午 · ${range}` : "休上午";
  if (row.shiftCode === "REST_PM") return range ? `休下午 · ${range}` : "休下午";
  if (row.shiftCode === "FULL") return range ? `上班 · ${range}` : "全天上班";
  if (range) return range;
  return row.shiftCode ? "排班" : "默认上班";
}

/**
 * 看板行没有记录（status 为 null）时的胶囊文案：
 * 休息（休全天）/ 待出勤（未来半天休/排班）/ 待打卡（今天还没结束），其余历史格子给「—」。
 */
export function pendingStatusLabel(row: AttendanceBoardRow, today: string): string {
  if (row.shiftCode === "REST_FULL") return "休息";
  if (row.workDate > today) return "待出勤";
  if (row.workDate === today) return "待打卡";
  return "—";
}

/** 补卡场景：BOTH = 整天没记录（上班卡必填、下班卡可选）；CLOCK_IN / CLOCK_OUT = 只缺其中一张卡 */
export type PatchMode = "BOTH" | "CLOCK_IN" | "CLOCK_OUT";

export const PATCH_MODE_LABELS: Record<PatchMode, string> = {
  BOTH: "补卡",
  CLOCK_IN: "补上班卡",
  CLOCK_OUT: "补下班卡",
};

/**
 * 这一格现在能不能补卡、属于哪种补卡场景（不能补返回 null）。
 * 口径与后端 /attendance/manage/patch 一致：不能补未来日期；两张卡都齐了不能再补。
 */
export function patchCapability(row: AttendanceBoardRow, today: string): PatchMode | null {
  // YYYY-MM-DD 定长，字符串比较就是日期比较
  if (row.workDate > today) return null;
  const record = row.record;
  if (!record) return "BOTH";
  const hasIn = Boolean(record.clockInAt);
  const hasOut = Boolean(record.clockOutAt);
  if (hasIn && hasOut) return null;
  return hasIn ? "CLOCK_OUT" : "CLOCK_IN";
}

export interface BoardEmployeeGroup {
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  rows: AttendanceBoardRow[];
}

/** 看板行按员工分组（保持服务端给出的员工顺序，组内按日期升序） */
export function groupBoardRows(rows: readonly AttendanceBoardRow[]): BoardEmployeeGroup[] {
  const groups: BoardEmployeeGroup[] = [];
  const byEmployee = new Map<string, BoardEmployeeGroup>();
  for (const row of rows) {
    const existing = byEmployee.get(row.employeeId);
    if (existing) {
      existing.rows.push(row);
      continue;
    }
    const group: BoardEmployeeGroup = {
      employeeId: row.employeeId,
      employeeName: row.employeeName,
      employeeNo: row.employeeNo,
      rows: [row],
    };
    byEmployee.set(row.employeeId, group);
    groups.push(group);
  }
  for (const group of groups) {
    group.rows.sort((a, b) => a.workDate.localeCompare(b.workDate));
  }
  return groups;
}
