/**
 * 考勤打卡口径（API / App / web-management 共用，2026-12-21 用户确认「标准版」）。
 *
 * 业务规则：
 * - 打卡时间只认服务端时间，员工端不可改；一天一对卡（上班卡 / 下班卡），
 *   两头班（落场再上班）的分段刷卡本轮不做，按天一对卡口径记录；
 * - 围栏：**可在任意门店打卡**（借调 / 跨店支援是常态，不限自己所属门店）——
 *   只要距「任一已配置坐标的在营门店」≤ 100 米即通过，记录归属就近的那家门店；
 *   门店未配置坐标时不谎称校验通过，记录里如实标「未做距离校验」（distance 为 null）；
 * - 迟到 = 上班卡晚于「班次开始 + 5 分钟宽限」；早退 = 下班卡早于「班次结束 − 5 分钟宽限」；
 * - 缺卡 = 有排班、且班次已结束，但当天没有记录，或只打了上班卡没打下班卡；
 * - 排班取自 schedule 模块（按天：上班 / 休上午 / 休下午 / 休全天）：
 *   · 未排班日打卡 → 记 NOT_SCHEDULED（不算迟到，供店长核对）；
 *   · 休全天上卡 → 记 REST_DAY（休息日打卡，不算迟到）；
 *   · 休上午 / 休下午按实际在岗区间（16:30–21:30 / 09:30–14:00）判定迟到早退。
 */

/** 门店围栏半径（米）：到门店坐标的距离超过它就不能打卡 */
export const ATTENDANCE_GEOFENCE_RADIUS_M = 100;

/**
 * 定位精度告警阈值（米）：GPS 精度差于它时仍允许打卡，但在记录里保留精度值，
 * 便于店长事后核对「记录距离 90 米其实漂移 300 米」这类情况。
 */
export const ATTENDANCE_ACCURACY_WARN_M = 200;

/** 迟到 / 早退宽限（分钟）：班次开始后 5 分钟内打上班卡不算迟到 */
export const ATTENDANCE_GRACE_MINUTES = 5;

/** 单次查询的日期区间上限（天）：一个日历 42 格 + 余量 */
export const ATTENDANCE_RANGE_MAX_DAYS = 62;

/** 考勤记录对外口径（App 列表 / 日历 / 管理端同一套状态） */
export const ATTENDANCE_STATUSES = [
  "NORMAL",
  "LATE",
  "EARLY_LEAVE",
  "LATE_EARLY_LEAVE",
  "MISSING",
  "NOT_SCHEDULED",
  "REST_DAY",
] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

/** 状态中文名（App 详情 / 管理端表格） */
export const ATTENDANCE_STATUS_LABELS: Record<AttendanceStatus, string> = {
  NORMAL: "正常",
  LATE: "迟到",
  EARLY_LEAVE: "早退",
  LATE_EARLY_LEAVE: "迟到·早退",
  MISSING: "缺卡",
  NOT_SCHEDULED: "未排班打卡",
  REST_DAY: "休息日打卡",
};

/** 日历格子里的短标（格子窄：正常 / 迟 / 早退 / 迟早 / 缺 / 未排 / 休打） */
export const ATTENDANCE_STATUS_SHORT_LABELS: Record<AttendanceStatus, string> = {
  NORMAL: "正常",
  LATE: "迟",
  EARLY_LEAVE: "早",
  LATE_EARLY_LEAVE: "迟早",
  MISSING: "缺",
  NOT_SCHEDULED: "未排",
  REST_DAY: "休打",
};

/** 一句话说明（详情卡 / 记录行的副标题） */
export const ATTENDANCE_STATUS_HINTS: Record<AttendanceStatus, string> = {
  NORMAL: "按排班正常打卡",
  LATE: "上班卡晚于班次开始",
  EARLY_LEAVE: "下班卡早于班次结束",
  LATE_EARLY_LEAVE: "上班迟到且下班早退",
  MISSING: "当天有排班但没有完整打卡记录",
  NOT_SCHEDULED: "当天没有排班，打卡已记录待店长核对",
  REST_DAY: "排休日仍打了卡，已记录待店长核对",
};

/** 今天还能做什么（App 大按钮的唯一依据，避免端上自己推算状态） */
export const ATTENDANCE_NEXT_ACTIONS = ["CLOCK_IN", "CLOCK_OUT", "DONE"] as const;
export type AttendanceNextAction = (typeof ATTENDANCE_NEXT_ACTIONS)[number];

/** 打卡来源：APP = 本人在手机端打卡；MANUAL = 店长在管理端补卡 */
export const ATTENDANCE_CLOCK_SOURCES = ["APP", "MANUAL"] as const;
export type AttendanceClockSource = (typeof ATTENDANCE_CLOCK_SOURCES)[number];

/** 补卡原因最大长度（与 attendance_records.patch_reason varchar(200) 一致） */
export const ATTENDANCE_PATCH_REASON_MAX = 100;
