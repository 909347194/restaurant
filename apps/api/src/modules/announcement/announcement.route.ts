/**
 * announcement route：前缀 /api/v1/announcements。
 * 员工端（登录即可，只读本人可见范围）：
 * - GET /active  当前生效（群聊顶部时效悬浮条）
 * - GET /        全部未撤回（含未开始/已过期归档）
 * - POST /:id/read 标记已读（幂等）
 * 管理端（announcement:publish，默认仅超管；店长/厨师长等门店角色 403）：
 * - POST /        发布（定时生效）
 * - DELETE /:id   撤回（立即消失）
 * - GET /manage   管理列表（含已撤回）
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import {
  authenticate,
  requirePasswordChanged,
  requirePermission,
} from "../auth/auth.middleware.js";
import {
  listActiveAnnouncementsHandler,
  listAnnouncementsForManageHandler,
  listAnnouncementsHandler,
  markAnnouncementReadHandler,
  publishAnnouncementHandler,
  revokeAnnouncementHandler,
} from "./announcement.controller.js";

export const announcementRouter: Router = Router();
announcementRouter.use(authenticate, requirePasswordChanged);

announcementRouter.get("/active", listActiveAnnouncementsHandler);
announcementRouter.get("/", listAnnouncementsHandler);
announcementRouter.post("/:id/read", markAnnouncementReadHandler);

announcementRouter.get(
  "/manage",
  requirePermission(PERMISSIONS.ANNOUNCEMENT_PUBLISH),
  listAnnouncementsForManageHandler,
);
announcementRouter.post(
  "/",
  requirePermission(PERMISSIONS.ANNOUNCEMENT_PUBLISH),
  publishAnnouncementHandler,
);
announcementRouter.delete(
  "/:id",
  requirePermission(PERMISSIONS.ANNOUNCEMENT_PUBLISH),
  revokeAnnouncementHandler,
);
