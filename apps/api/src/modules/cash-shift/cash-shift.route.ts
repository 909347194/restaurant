/**
 * cash-shift route：交班记录（店内收银交班 + 财务/管理端只读查询）。
 * 角色门槛复用收银台权限矩阵 POS_ACCESS：
 * - 交班写：POS_ACCESS.cashier（店长 + 经理）；
 * - 记录读：POS_ACCESS.shiftRead（店长/经理 + 财务/超管只读）；
 * 数据范围仍由 service 的 resolveStoreScope + assertStoreInScope 二次校验。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requirePermission } from "../auth/auth.middleware.js";
import {
  createCashShiftHandler,
  getCashShiftHandler,
  listCashShiftsHandler,
} from "./cash-shift.controller.js";

export const cashShiftRouter: Router = Router();
cashShiftRouter.use(authenticate, requirePasswordChanged);

cashShiftRouter.post("/", requirePermission(PERMISSIONS.POS_CASHIER_WRITE), createCashShiftHandler);
cashShiftRouter.get("/", requirePermission(PERMISSIONS.POS_SHIFT_READ), listCashShiftsHandler);
cashShiftRouter.get("/:id", requirePermission(PERMISSIONS.POS_SHIFT_READ), getCashShiftHandler);
