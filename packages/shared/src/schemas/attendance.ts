import { z } from "zod";
import {
  ATTENDANCE_NEXT_ACTIONS,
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
