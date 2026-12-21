import { z } from "zod";
import {
  ATTENDANCE_CLOCK_SOURCES,
  ATTENDANCE_NEXT_ACTIONS,
  ATTENDANCE_PATCH_REASON_MAX,
  ATTENDANCE_RANGE_MAX_DAYS,
  ATTENDANCE_STATUSES,
} from "../constants/attendance.js";
import { SCHEDULE_SHIFT_CODES } from "../constants/schedule.js";
import { scheduleDateSchema } from "./schedule.js";

/**
 * 考勤契约（员工 App 打卡 + 本月记录 + 后续管理端补卡/复核共用）。
 *
 * - 打卡 `POST /api/v1/attendance/clock-in|clock-out`：只传定位，时间由服务端记录；
 * - 今日 `GET /api/v1/attendance/me/today`：当天排班 + 打卡记录 + 下一步动作；
 * - 我的记录 `GET /api/v1/attendance/me/records?from=&to=`：区间内记录（含缺卡口径）。
 */

/** 打卡定位：WGS84/GCJ02 由端上 expo-location 决定，服务端只做距离计算 */
export const attendancePunchSchema = z.object({
  latitude: z.number().min(-90, "纬度超出范围").max(90, "纬度超出范围"),
  longitude: z.number().min(-180, "经度超出范围").max(180, "经度超出范围"),
  /** 定位精度（米）：端上 expo-location 的 accuracy；缺省视为未知，不参与判定 */
  accuracy: z.number().min(0).max(10_000).nullable().optional(),
});
export type AttendancePunchInput = z.infer<typeof attendancePunchSchema>;

/** 迟到 / 早退分钟数（向上取整；0 = 未迟到/未早退） */
const minutesSchema = z.number().int().min(0);

/** 一条考勤记录（每天最多一条；上班卡与下班卡在同一行） */
export const attendanceRecordSchema = z.object({
  id: z.string(),
  /** 打卡发生地门店（借调 / 支持跨店时与员工所属门店不同） */
  storeId: z.string(),
  storeName: z.string(),
  employeeId: z.string(),
  /** YYYY-MM-DD（按门店所在时区 Asia/Shanghai 的日历日） */
  workDate: z.string(),
  /** 当天排班快照（未排班时为 null；REST_FULL 无起止时间） */
  scheduleShiftCode: z.enum(SCHEDULE_SHIFT_CODES).nullable(),
  scheduleStartTime: z.string().nullable(),
  scheduleEndTime: z.string().nullable(),
  clockInAt: z.string().nullable(),
  clockOutAt: z.string().nullable(),
  /** 打卡点距门店的米数；门店未配置坐标时为 null（不谎报为 0） */
  clockInDistance: z.number().int().nullable(),
  clockInAccuracy: z.number().int().nullable(),
  clockOutDistance: z.number().int().nullable(),
  clockOutAccuracy: z.number().int().nullable(),
  status: z.enum(ATTENDANCE_STATUSES),
  lateMinutes: minutesSchema,
  earlyLeaveMinutes: minutesSchema,
  /** 记录上锁定的围栏半径快照（之后改口径不影响历史记录的解读） */
  geofenceRadiusM: z.number().int(),
  /** 打卡来源：APP = 本人打卡；MANUAL = 店长管理端补卡 */
  clockInSource: z.enum(ATTENDANCE_CLOCK_SOURCES),
  clockOutSource: z.enum(ATTENDANCE_CLOCK_SOURCES).nullable(),
  /** 补卡留痕（仅补卡过的记录有值） */
  patchedByName: z.string().nullable(),
  patchedAt: z.string().nullable(),
  patchReason: z.string().nullable(),
  /** 复核留痕：店长对「未排班打卡 / 休息日打卡 / 未做距离校验」等异常记录点过确认 */
  reviewedByName: z.string().nullable(),
  reviewedAt: z.string().nullable(),
});
export type AttendanceRecord = z.infer<typeof attendanceRecordSchema>;

/** 今天（App 打卡页）：排班 + 记录 + 下一步动作，端上不自己推算状态 */
export const attendanceTodayResponseSchema = z.object({
  /** 门店时区的今天 YYYY-MM-DD */
  date: z.string(),
  /** 服务端时间（ISO 8601 UTC）：端上用它校时，避免手机时间被改导致误判 */
  serverTime: z.string(),
  /**
   * 本次打卡归属的门店：有记录时 = 记录上的打卡门店；无记录时 = 员工所属门店（可能为 null）。
   * 借调员工在别的门店打卡时，这里就是那家门店。
   */
  store: z
    .object({
      id: z.string(),
      name: z.string(),
    })
    .nullable(),
  /** 员工档案上的所属门店（借调打卡时与 store 不同；总部账号为 null） */
  homeStore: z
    .object({
      id: z.string(),
      name: z.string(),
    })
    .nullable(),
  /** 是否已有「可校验坐标的门店」：false 时打卡不做距离校验（如实告知，不假装通过） */
  geofenceConfigured: z.boolean(),
  schedule: z
    .object({
      shiftCode: z.enum(SCHEDULE_SHIFT_CODES),
      startTime: z.string().nullable(),
      endTime: z.string().nullable(),
      note: z.string().nullable(),
    })
    .nullable(),
  record: attendanceRecordSchema.nullable(),
  nextAction: z.enum(ATTENDANCE_NEXT_ACTIONS),
  geofenceRadiusM: z.number().int(),
});
export type AttendanceTodayResponse = z.infer<typeof attendanceTodayResponseSchema>;

function daysInclusive(from: string, to: string): number {
  const start = Date.UTC(
    Number(from.slice(0, 4)),
    Number(from.slice(5, 7)) - 1,
    Number(from.slice(8, 10)),
  );
  const end = Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)));
  return Math.floor((end - start) / 86_400_000) + 1;
}

/** 我的考勤记录查询：区间 （App 月历 42 格 → 相邻月补齐格也有标记） */
export const attendanceRecordsQuerySchema = z
  .object({ from: scheduleDateSchema, to: scheduleDateSchema })
  .superRefine((value, ctx) => {
    const days = daysInclusive(value.from, value.to);
    if (days < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["to"],
        message: "结束日期不能早于开始日期",
      });
      return;
    }
    if (days > ATTENDANCE_RANGE_MAX_DAYS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["to"],
        message: `单次最多查询 ${ATTENDANCE_RANGE_MAX_DAYS} 天`,
      });
    }
  });
export type AttendanceRecordsQuery = z.infer<typeof attendanceRecordsQuerySchema>;

export const attendanceRecordsResponseSchema = z.object({
  from: z.string(),
  to: z.string(),
  entries: z.array(attendanceRecordSchema),
});
export type AttendanceRecordsResponse = z.infer<typeof attendanceRecordsResponseSchema>;

/* ============================================================================
 * 管理端（超管 / 店长 / 经理 / 厨师长；副厨师长继承）：考勤看板 + 工时汇总 + 补卡 + 复核
 * ========================================================================== */

/** 管理端查询（看板 / 汇总共用）：必须指明门店 + 区间（≤62 天，与本人记录同一口径） */
export const attendanceManageQuerySchema = z
  .object({
    storeId: z.string().uuid("门店 ID 须为 UUID"),
    from: scheduleDateSchema,
    to: scheduleDateSchema,
  })
  .superRefine((value, ctx) => {
    const days = daysInclusive(value.from, value.to);
    if (days < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["to"],
        message: "结束日期不能早于开始日期",
      });
      return;
    }
    if (days > ATTENDANCE_RANGE_MAX_DAYS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["to"],
        message: `单次最多查询 ${ATTENDANCE_RANGE_MAX_DAYS} 天`,
      });
    }
  });
export type AttendanceManageQuery = z.infer<typeof attendanceManageQuerySchema>;

/**
 * 考勤看板的一行 = 一个人一天（只给「有排班 或 有打卡记录」的格子，全空的日子不返回）。
 * status 是综合判定：有记录 → 记录状态（缺下班卡且班次已过推导为 MISSING）；
 * 有排班（需上班）但没有任何记录且班次已结束 → MISSING；其余无记录场合为 null。
 */
export const attendanceBoardRowSchema = z.object({
  employeeId: z.string(),
  employeeName: z.string(),
  employeeNo: z.string(),
  workDate: z.string(),
  shiftCode: z.enum(SCHEDULE_SHIFT_CODES).nullable(),
  scheduleStartTime: z.string().nullable(),
  scheduleEndTime: z.string().nullable(),
  status: z.enum(ATTENDANCE_STATUSES).nullable(),
  record: attendanceRecordSchema.nullable(),
});
export type AttendanceBoardRow = z.infer<typeof attendanceBoardRowSchema>;

export const attendanceBoardResponseSchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  from: z.string(),
  to: z.string(),
  rows: z.array(attendanceBoardRowSchema),
});
export type AttendanceBoardResponse = z.infer<typeof attendanceBoardResponseSchema>;

/** 每人区间汇总（工时统计）：迟到早退按次数算，不折算金额（工资口径在 payroll 模块） */
export const attendanceSummaryItemSchema = z.object({
  employeeId: z.string(),
  employeeName: z.string(),
  employeeNo: z.string(),
  /** 应出勤天数：排班需要上班（FULL / REST_AM / REST_PM）且班次已开始的天数 */
  scheduledDays: z.number().int().nonnegative(),
  /** 实际出勤天数：排班应上班且当天有上班卡（含补卡）；未排班 / 休息日打卡单独计数 */
  attendedDays: z.number().int().nonnegative(),
  lateCount: z.number().int().nonnegative(),
  lateMinutes: z.number().int().nonnegative(),
  earlyLeaveCount: z.number().int().nonnegative(),
  earlyLeaveMinutes: z.number().int().nonnegative(),
  /** 缺卡次数：有排班但整天没记录，或只有上班卡没有下班卡（班次已结束） */
  missingCount: z.number().int().nonnegative(),
  /** 未排班打卡次数 / 休息日打卡次数（待店长核对的事实） */
  notScheduledCount: z.number().int().nonnegative(),
  restDayCount: z.number().int().nonnegative(),
  /** 工时（分钟）：仅统计当天上下班卡都有的记录（clockOut − clockIn），没有下班卡的不瞎估 */
  workedMinutes: z.number().int().nonnegative(),
});
export type AttendanceSummaryItem = z.infer<typeof attendanceSummaryItemSchema>;

export const attendanceSummaryResponseSchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  from: z.string(),
  to: z.string(),
  items: z.array(attendanceSummaryItemSchema),
});
export type AttendanceSummaryResponse = z.infer<typeof attendanceSummaryResponseSchema>;

/**
 * 补卡：给某员工某天补上班卡 / 下班卡（至少一项），必须写原因。
 * 规则（service 层校验）：
 * - 只能给本店在职员工补卡，且日期不能是未来；
 * - 补卡时间必须落在该自然日（Asia/Shanghai）内；
 * - 已有完整一天记录 → 不许再补（400）；
 * - 已有上班卡缺下班卡 → 只能补下班卡；整天没记录 → 必须补上班卡（下班卡可同补）；
 * - 补卡后按「排班快照 + 补卡时间」重算迟到 / 早退 / 缺卡，并把来源标成 MANUAL、清空旧复核标记。
 */
export const attendancePatchSchema = z
  .object({
    employeeId: z.string().uuid("员工 ID 须为 UUID"),
    workDate: scheduleDateSchema,
    clockInAt: z.string().datetime({ offset: true }).nullable().optional(),
    clockOutAt: z.string().datetime({ offset: true }).nullable().optional(),
    reason: z
      .string()
      .trim()
      .min(1, "请填写补卡原因")
      .max(ATTENDANCE_PATCH_REASON_MAX, `补卡原因最多 ${ATTENDANCE_PATCH_REASON_MAX} 字`),
  })
  .refine((value) => Boolean(value.clockInAt) || Boolean(value.clockOutAt), {
    message: "至少填写上班卡或下班卡时间",
    path: ["clockInAt"],
  });
export type AttendancePatchInput = z.infer<typeof attendancePatchSchema>;

/** 复核：店长确认一条异常打卡记录（幂等；已复核过返回原复核信息，不覆盖复核人） */
export const attendanceReviewSchema = z.object({
  recordId: z.string().uuid("考勤记录 ID 须为 UUID"),
});
export type AttendanceReviewInput = z.infer<typeof attendanceReviewSchema>;
