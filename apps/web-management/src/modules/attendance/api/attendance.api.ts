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
 * 后端写接口只认 attendance:manage、读接口只认 attendance:read（两码都只授门店管理层）；
 * 管理端「考勤查询」页按职能授权（attendance:read ∧ 总部职能域，当前总部尚无考勤职能角色）。
 */
export const attendanceApi = {
  board: (params: AttendanceManageQuery) =>
    http.get<AttendanceBoardResponse>("/attendance/manage/board", { params }),
  summary: (params: AttendanceManageQuery) =>
    http.get<AttendanceSummaryResponse>("/attendance/manage/summary", { params }),
};