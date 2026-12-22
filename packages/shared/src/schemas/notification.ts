import { z } from "zod";

/**
 * 站内通知 / 设备推送（通知触达，2026-12-22）。
 *
 * 口径：只推「与我相关、需要我知道」的业务变动，不推营销与群聊流水：
 * - SCHEDULE_CHANGED：我的排班被店长/厨师长改动（含新增、换班次、清空、备注变化）；
 * - ATTENDANCE_PATCHED：店长/经理/厨师长给我补了考勤卡；
 * - ATTENDANCE_REVIEWED：我的异常考勤记录被复核；
 * - ANNOUNCEMENT_PUBLISHED：可见范围内发布了新公告（立即生效的才推，定时公告不补推）。
 * 每条通知带 `data.route`（App 内深链），App 端只按白名单路由跳转。
 */
export const NOTIFICATION_TYPES = [
  "SCHEDULE_CHANGED",
  "ATTENDANCE_PATCHED",
  "ATTENDANCE_REVIEWED",
  "ANNOUNCEMENT_PUBLISHED",
  "GUEST_CHAT_WAITING",
] as const;

export const notificationTypeSchema = z.enum(NOTIFICATION_TYPES);
export type NotificationType = z.infer<typeof notificationTypeSchema>;

/** 通知类型中文名（展示口径，不参与鉴权） */
export const NOTIFICATION_TYPE_LABELS: Record<NotificationType, string> = {
  SCHEDULE_CHANGED: "排班变动",
  ATTENDANCE_PATCHED: "补卡完成",
  ATTENDANCE_REVIEWED: "考勤复核",
  ANNOUNCEMENT_PUBLISHED: "公告",
  GUEST_CHAT_WAITING: "顾客接待",
};

export const notificationSchema = z.object({
  id: z.string(),
  type: notificationTypeSchema,
  title: z.string(),
  body: z.string(),
  /** 深链参数（如 { route: "/schedule" }）；App 端按白名单处理，不认识的路由只标已读不跳 */
  data: z.record(z.unknown()),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export type NotificationItem = z.infer<typeof notificationSchema>;

export const notificationListSchema = z.object({
  /** 最近的通知（按时间倒序，服务端上限 50 条） */
  items: z.array(notificationSchema),
  unreadCount: z.number().int().nonnegative(),
});
export type NotificationList = z.infer<typeof notificationListSchema>;

/** 设备推送令牌注册（App 登录后上报 ExpoPushToken；同一令牌换人登录时归属改到新员工） */
export const registerDeviceTokenSchema = z.object({
  token: z.string().trim().min(8).max(255),
  platform: z.enum(["ios", "android", "unknown"]).default("unknown"),
});
export type RegisterDeviceTokenInput = z.infer<typeof registerDeviceTokenSchema>;

/** 设备推送令牌注销（退出登录 / 换账号时调用；只能注销自己名下的令牌） */
export const unregisterDeviceTokenSchema = z.object({
  token: z.string().trim().min(8).max(255),
});
export type UnregisterDeviceTokenInput = z.infer<typeof unregisterDeviceTokenSchema>;
