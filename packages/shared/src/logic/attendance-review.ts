/**
 * 考勤「异常记录」判定（后端复核校验与管理端页面共用同一口径，避免两边各写一套）。
 *
 * 哪些记录需要店长复核：
 * 1. 未排班打卡（NOT_SCHEDULED）/ 休息日打卡（REST_DAY）—— 不是违规，但排班对不上，要店长确认；
 * 2. 缺卡（MISSING：有上班卡没下班卡、班次已结束）—— 复核确认后由店长补卡或按缺卡处理；
 * 3. 未做距离校验（clockInDistance 或 clockOutDistance 为 null）—— 门店没配坐标或管理端补的卡，
 *    位置没被验证过，要人看一眼。
 *
 * 迟到 / 早退是规则直接算出来的（且距离已校验），不需要复核。
 */
import type { AttendanceRecord } from "../schemas/attendance.js";

export function isAttendanceRecordAbnormal(
  record: Pick<AttendanceRecord, "status" | "clockInDistance" | "clockOutAt" | "clockOutDistance">,
): boolean {
  if (
    record.status === "NOT_SCHEDULED" ||
    record.status === "REST_DAY" ||
    record.status === "MISSING"
  ) {
    return true;
  }
  if (record.clockInDistance === null) return true;
  if (record.clockOutAt !== null && record.clockOutDistance === null) return true;
  return false;
}

/** 异常且还没被店长复核过 → 待复核（管理端看板高亮用） */
export function isAttendanceRecordPendingReview(
  record: Pick<
    AttendanceRecord,
    "status" | "clockInDistance" | "clockOutAt" | "clockOutDistance" | "reviewedAt"
  >,
): boolean {
  return record.reviewedAt === null && isAttendanceRecordAbnormal(record);
}
