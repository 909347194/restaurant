/**
 * notification route：前缀 /api/v1/notifications（登录即可，只操作本人数据，无需额外权限码）。
 * - GET    /                 我的通知（最近 50 条 + 未读数）
 * - GET    /unread-count     仅未读数（铃铛角标轮询）
 * - POST   /:id/read         标记单条已读（只能标自己的，找不到 404）
 * - POST   /read-all         全部标已读
 * - POST   /device-tokens    注册设备推送令牌（App 登录后上报 ExpoPushToken）
 * - DELETE /device-tokens    注销设备推送令牌（退出登录时调用）
 */
import { Router } from "express";
import { authenticate, requirePasswordChanged } from "../auth/auth.middleware.js";
import {
  getMyUnreadCountHandler,
  listMyNotificationsHandler,
  markAllNotificationsReadHandler,
  markNotificationReadHandler,
  registerDeviceTokenHandler,
  unregisterDeviceTokenHandler,
} from "./notification.controller.js";

export const notificationRouter: Router = Router();
notificationRouter.use(authenticate, requirePasswordChanged);

notificationRouter.get("/", listMyNotificationsHandler);
notificationRouter.get("/unread-count", getMyUnreadCountHandler);
notificationRouter.post("/read-all", markAllNotificationsReadHandler);
notificationRouter.delete("/device-tokens", unregisterDeviceTokenHandler);
notificationRouter.post("/device-tokens", registerDeviceTokenHandler);
notificationRouter.post("/:id/read", markNotificationReadHandler);
