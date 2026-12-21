import type {
  AttendanceBoardResponse,
  AttendancePatchInput,
  AttendancePunchInput,
  AttendanceRecord,
  AttendanceRecordsResponse,
  AttendanceReviewInput,
  AttendanceSummaryResponse,
  AttendanceTodayResponse,
} from "@restaurant/shared";
import { http } from "@/src/core/http/client";

/**
 * 考勤接口（App）：
 * - today：今日排班 + 打卡记录 + 下一步动作（服务端算好，端上不自己推算状态）；
 * - records：本人区间记录（月历 42 格区间）；
 * - clockIn / clockOut：只上报定位，时间由服务端记录，员工不可改；
 * - manageBoard / manageSummary：按门店看区间看板与工时汇总（店长/经理/厨师长带 attendance:manage，副厨师长继承；总部职能域持 attendance:read 只读，走管理端页面）；
 * - managePatch / manageReview：补卡、复核异常记录 —— 仅门店写（attendance:manage），管理端不补卡、不复核。
 *   数据范围由服务端按登录者收口。
 */
export const attendanceApi = {
  today: () => http.get<AttendanceTodayResponse>("/attendance/me/today"),

  records: (from: string, to: string) =>
    http.get<AttendanceRecordsResponse>("/attendance/me/records", { params: { from, to } }),

  clockIn: (punch: AttendancePunchInput) =>
    http.post<AttendanceRecord>("/attendance/clock-in", punch),

  clockOut: (punch: AttendancePunchInput) =>
    http.post<AttendanceRecord>("/attendance/clock-out", punch),

  manageBoard: (storeId: string, from: string, to: string) =>
    http.get<AttendanceBoardResponse>("/attendance/manage/board", {
      params: { storeId, from, to },
    }),

  manageSummary: (storeId: string, from: string, to: string) =>
    http.get<AttendanceSummaryResponse>("/attendance/manage/summary", {
      params: { storeId, from, to },
    }),

  managePatch: (input: AttendancePatchInput) =>
    http.post<AttendanceRecord>("/attendance/manage/patch", input),

  manageReview: (input: AttendanceReviewInput) =>
    http.post<AttendanceRecord>("/attendance/manage/review", input),
};

export const attendanceKeys = {
  all: ["attendance"] as const,
  today: (employeeId: string, date: string) =>
    [...attendanceKeys.all, "today", employeeId, date] as const,
  records: (employeeId: string, from: string, to: string) =>
    [...attendanceKeys.all, "records", employeeId, from, to] as const,
  manageBoard: (storeId: string, from: string, to: string) =>
    [...attendanceKeys.all, "manage-board", storeId, from, to] as const,
  manageSummary: (storeId: string, from: string, to: string) =>
    [...attendanceKeys.all, "manage-summary", storeId, from, to] as const,
};
