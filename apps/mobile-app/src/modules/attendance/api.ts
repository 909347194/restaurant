import type {
  AttendancePunchInput,
  AttendanceRecord,
  AttendanceRecordsResponse,
  AttendanceTodayResponse,
} from "@restaurant/shared";
import { http } from "@/src/core/http/client";

/**
 * 考勤接口（App）：
 * - today：今日排班 + 打卡记录 + 下一步动作（服务端算好，端上不自己推算状态）；
 * - records：本人区间记录（月历 42 格区间）；
 * - clockIn / clockOut：只上报定位，时间由服务端记录，员工不可改。
 */
export const attendanceApi = {
  today: () => http.get<AttendanceTodayResponse>("/attendance/me/today"),

  records: (from: string, to: string) =>
    http.get<AttendanceRecordsResponse>("/attendance/me/records", { params: { from, to } }),

  clockIn: (punch: AttendancePunchInput) =>
    http.post<AttendanceRecord>("/attendance/clock-in", punch),

  clockOut: (punch: AttendancePunchInput) =>
    http.post<AttendanceRecord>("/attendance/clock-out", punch),
};

export const attendanceKeys = {
  all: ["attendance"] as const,
  today: (employeeId: string, date: string) =>
    [...attendanceKeys.all, "today", employeeId, date] as const,
  records: (employeeId: string, from: string, to: string) =>
    [...attendanceKeys.all, "records", employeeId, from, to] as const,
};
