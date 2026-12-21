import type {
  AttendanceBoardResponse,
  AttendanceManageQuery,
  AttendanceSummaryResponse,
} from "@restaurant/shared";
import { http } from "@/api/http";

/**
 * 考勤查询接口（管理端 · 只读）：看板 + 工时汇总。
 *
 * 只封装 GET：管理端不写入、不介入考勤——补卡（patch）、复核（review）只在员工 App 由门店管理层操作，
 * 后端写接口也只认 attendance:manage；管理端账号（总部职能域）持 attendance:read 只读。
 */
export const attendanceApi = {
  board: (params: AttendanceManageQuery) =>
    http.get<AttendanceBoardResponse>("/attendance/manage/board", { params }),
  summary: (params: AttendanceManageQuery) =>
    http.get<AttendanceSummaryResponse>("/attendance/manage/summary", { params }),
};