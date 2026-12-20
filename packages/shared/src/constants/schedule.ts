/**
 * 排班与休息安排口径（App / API / 考勤共用）。
 *
 * 业务规则（用户 2026-12-21 确认并修正）：
 * - 餐饮按「天」排班，正常上班都是 **全天**（FULL）；特殊的是休息，分 **休上午 / 休下午 / 休一天**：
 *   - 全天 FULL：默认上班日（上午 + 下午都在岗）；
 *   - 休上午 REST_AM：上午休息，下午到店（只上下午段）；
 *   - 休下午 REST_PM：下午休息，上午到店（只上上午段）；
 *   - 休一天 REST_FULL：全天休息，无需打卡（即管理者直接排休，无审批流）。
 * - 每人每天最多一条；排班由店长与厨师长维护；普通员工只能看自己的排班；
 * - 班次起止时间随排班行快照落库（start_time / end_time），之后调整模板不影响历史考勤判定。
 */

/** 一天被拆成两个半段：上午段 / 下午段（餐饮常见的两头班，中间落场休息） */
export const SCHEDULE_HALF_DAY_PERIODS = {
  AM: { startTime: "09:30", endTime: "14:00" },
  PM: { startTime: "16:30", endTime: "21:30" },
} as const;

export const SCHEDULE_SHIFT_CODES = ["FULL", "REST_AM", "REST_PM", "REST_FULL"] as const;
export type ScheduleShiftCode = (typeof SCHEDULE_SHIFT_CODES)[number];

/** 班次中文名（App / 管理端统一口径） */
export const SCHEDULE_SHIFT_LABELS: Record<ScheduleShiftCode, string> = {
  FULL: "全天",
  REST_AM: "休上午",
  REST_PM: "休下午",
  REST_FULL: "休一天",
};

/** 日历格子里的短标（格子窄：全 / 休上 / 休下 / 休） */
export const SCHEDULE_SHIFT_SHORT_LABELS: Record<ScheduleShiftCode, string> = {
  FULL: "全",
  REST_AM: "休上",
  REST_PM: "休下",
  REST_FULL: "休",
};

/** 一句话说明（详情卡 / 表单提示用） */
export const SCHEDULE_SHIFT_HINTS: Record<ScheduleShiftCode, string> = {
  FULL: "全天上班",
  REST_AM: "上午休息，下午到店",
  REST_PM: "下午休息，上午到店",
  REST_FULL: "全天休息，无需打卡",
};

export interface ScheduleShiftTemplate {
  /** HH:mm（24 小时制）；= 当天需要在岗区间的起止（考勤据此判定迟到/早退） */
  startTime: string;
  /** HH:mm；晚班在 23:00 前结束，避免跨日归属歧义 */
  endTime: string;
}

/**
 * 默认班次时间：排班写入时快照到 start_time / end_time；REST_FULL 无时间。
 * - FULL 全天 = 上午段开始 ~ 下午段结束（09:30–21:30，中间落场休息，不单独记打卡）；
 * - REST_AM 休上午 = 只上下午段（16:30–21:30）；
 * - REST_PM 休下午 = 只上上午段（09:30–14:00）。
 */
export const SCHEDULE_SHIFT_TEMPLATES: Record<ScheduleShiftCode, ScheduleShiftTemplate | null> = {
  FULL: {
    startTime: SCHEDULE_HALF_DAY_PERIODS.AM.startTime,
    endTime: SCHEDULE_HALF_DAY_PERIODS.PM.endTime,
  },
  REST_AM: { ...SCHEDULE_HALF_DAY_PERIODS.PM },
  REST_PM: { ...SCHEDULE_HALF_DAY_PERIODS.AM },
  REST_FULL: null,
};

/** 单次查询/批量写入的日期范围上限（天）：一个日历 42 格 + 余量 */
export const SCHEDULE_RANGE_MAX_DAYS = 62;
/** 一次批量排班最多提交的条数（一个门店一个月的全员量级） */
export const SCHEDULE_BATCH_MAX_ENTRIES = 500;
/** 排班备注最大长度（如「调休」「事假」） */
export const SCHEDULE_NOTE_MAX = 100;
