/**
 * schedule route：前缀 /api/v1/schedules。
 * - GET /my：登录即可（只返回当前登录者本人的排班）；
 * - GET /store、PUT /：排班管理（route 层先按 schedule:manage 拦一道，service 内再按门店数据范围判定）。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import {
  authenticate,
  requirePasswordChanged,
  requirePermission,
} from "../auth/auth.middleware.js";
import {
  batchUpsertSchedulesHandler,
  getMyScheduleHandler,
  getStoreScheduleHandler,
} from "./schedule.controller.js";

export const scheduleRouter: Router = Router();
scheduleRouter.use(authenticate, requirePasswordChanged);
scheduleRouter.get("/my", getMyScheduleHandler);
scheduleRouter.get(
  "/store",
  requirePermission(PERMISSIONS.SCHEDULE_MANAGE),
  getStoreScheduleHandler,
);
scheduleRouter.put(
  "/",
  requirePermission(PERMISSIONS.SCHEDULE_MANAGE),
  batchUpsertSchedulesHandler,
);
