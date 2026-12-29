/**
 * employee-group route：前缀 /api/v1/employee-groups（排班页「快捷名单」）。
 * - GET  /?storeId=：读本店名单；
 * - PUT  /         ：整店整体保存。
 * 两个端点都按 schedule:manage 拦一道（route 层），service 内再按门店数据范围判定（读可见、写可写）。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import {
  authenticate,
  requirePasswordChanged,
  requirePermission,
} from "../auth/auth.middleware.js";
import {
  listEmployeeGroupsHandler,
  saveEmployeeGroupsHandler,
} from "./employee-group.controller.js";

export const employeeGroupRouter: Router = Router();
employeeGroupRouter.use(authenticate, requirePasswordChanged);
employeeGroupRouter.get(
  "/",
  requirePermission(PERMISSIONS.SCHEDULE_MANAGE),
  listEmployeeGroupsHandler,
);
employeeGroupRouter.put(
  "/",
  requirePermission(PERMISSIONS.SCHEDULE_MANAGE),
  saveEmployeeGroupsHandler,
);
