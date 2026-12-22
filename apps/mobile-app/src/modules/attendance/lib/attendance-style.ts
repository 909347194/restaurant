import {
  ATTENDANCE_STATUS_HINTS,
  ATTENDANCE_STATUS_LABELS,
  ATTENDANCE_STATUS_SHORT_LABELS,
  type AttendanceStatus,
} from "@restaurant/shared";

/**
 * 考勤状态的视觉口径（今日卡 / 日历短标 / 详情卡共用一处）。
 * 只用语义色：正常 = 品牌绿、迟到/早退 = 橙、缺卡 = 红、未排班/休息日打卡 = 蓝（需店长核对，不算错）。
 */
export interface AttendanceStatusStyle {
  /** 胶囊底色 + 文字色 */
  chip: string;
  /** 日历短标文字色 */
  marker: string;
}

export const ATTENDANCE_STATUS_STYLES: Record<AttendanceStatus, AttendanceStatusStyle> = {
  NORMAL: { chip: "bg-secondary text-primary", marker: "text-primary" },
  LATE: { chip: "bg-warning/10 text-warning", marker: "text-warning" },
  EARLY_LEAVE: { chip: "bg-warning/10 text-warning", marker: "text-warning" },
  LATE_EARLY_LEAVE: { chip: "bg-warning/10 text-warning", marker: "text-warning" },
  MISSING: { chip: "bg-destructive/10 text-destructive", marker: "text-destructive" },
  NOT_SCHEDULED: { chip: "bg-info/10 text-info", marker: "text-info" },
  REST_DAY: { chip: "bg-muted text-muted-foreground", marker: "text-muted-foreground" },
};

export function statusLabel(status: AttendanceStatus): string {
  return ATTENDANCE_STATUS_LABELS[status];
}

export function statusShortLabel(status: AttendanceStatus): string {
  return ATTENDANCE_STATUS_SHORT_LABELS[status];
}

export function statusHint(status: AttendanceStatus): string {
  return ATTENDANCE_STATUS_HINTS[status];
}

/** 迟到/早退分钟数的中文文案（0 分钟不显示，避免「迟到 0 分钟」这种噪音） */
export function minutesText(lateMinutes: number, earlyLeaveMinutes: number): string | null {
  const parts: string[] = [];
  if (lateMinutes > 0) parts.push(`迟到 ${lateMinutes} 分钟`);
  if (earlyLeaveMinutes > 0) parts.push(`早退 ${earlyLeaveMinutes} 分钟`);
  return parts.length > 0 ? parts.join(" · ") : null;
}
