/**
 * report route：独立前缀 /api/v1/reports，全部只读。
 * - 财务 / 超管：跨店（resolveStoreScope 返回全部门店）；
 * - 门店管理层（店长/经理/厨师长/副厨师长）：本店，数据范围由 resolveStoreScope 按组织子树锁定，
 *   指定他店由 assertStoreInScope 拦 403；普通员工与其他总部职能仍 403。
 */
import { Router } from "express";
import { ROLE_CODES, STORE_MANAGEMENT_ROLES } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requireRoles } from "../auth/auth.middleware.js";
import { getSalesReportHandler } from "./report.controller.js";

export const reportRouter: Router = Router();
reportRouter.use(
  authenticate,
  requirePasswordChanged,
  requireRoles(ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES),
);

reportRouter.get("/sales", getSalesReportHandler);
