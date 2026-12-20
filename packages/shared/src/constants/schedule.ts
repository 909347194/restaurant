/**
 * 排班与休息安排口径（App / API / 考勤共用）。
 *
 * 业务规则（用户 2026-12-21 确认）：
 * - 排班按「天」：每人每天最多一条，班次为 早班 / 中班 / 晚班 / 休（REST 即管理者直接排休）；
 * - 排班由店长与厨师长维护；普通员工只能看自己的排班；
 * - 「休」不要求打卡，其余班次供考勤判定迟到/早退（开始/结束时间随排班行快照落库，之后调整模板不影响历史）。
 */
export const SCHEDULE_SHIFT_CODES = ["MORNING", "MIDDLE", "EVENING", "REST"] as const;
export type ScheduleShiftCode = (typeof SCHEDULE_SHIFT_CODES)[number];

/** 班次中文名（App / 管理端统一口径） */
export const SCHEDULE_SHIFT_LABELS: Record<ScheduleShiftCode, string> = {
  MORNING: "早班",
  MIDDLE: "中班",
  EVENING: "晚班",
  REST: "休",
};

/** 日历格子里的单字短标（空间只够一个字） */
export const SCHEDULE_SHIFT_SHORT_LABELS: Record<ScheduleShiftCode, string> = {
  MORNING: "早",
  MIDDLE: "中",
  EVENING: "晚",
  REST: "休",
};

export interface ScheduleShiftTemplate {
  /** HH:mm（24 小时制） */
  startTime: string;
  /** HH:mm；晚班跨零点前结束（23:00），避免跨日归属歧义 */
  endTime: string;
}

/** 默认班次时间：排班写入时快照到 start_time / end_time；REST 无时间 */
export const SCHEDULE_SHIFT_TEMPLATES: Record<ScheduleShiftCode, ScheduleShiftTemplate | null> = {
  MORNING: { startTime: "09:00", endTime: "17:00" },
  MIDDLE: { startTime: "12:00", endTime: "20:00" },
  EVENING: { startTime: "15:00", endTime: "23:00" },
  REST: null,
};

/** 单次查询/批量写入的日期范围上限（天）：一个日历 42 格 + 余量 */
export const SCHEDULE_RANGE_MAX_DAYS = 62;
/** 一次批量排班最多提交的条数（一个门店一个月的全员量级） */
export const SCHEDULE_BATCH_MAX_ENTRIES = 500;
/** 排班备注最大长度（如「调休」「事假」） */
export const SCHEDULE_NOTE_MAX = 100;
