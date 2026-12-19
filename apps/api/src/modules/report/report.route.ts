/**
 * report route：独立前缀 /api/v1/reports，全部只读。
 * 每个路由单独挂 requirePermission，功能权限码来自 shared 的 PERMISSIONS：
 * - 销售报表 / 资金日报：财务 / 超管 / 门店管理层；
 * - 数据范围由 resolveStoreScope 按组织子树锁定，指定他店由 assertStoreInScope 拦 403；
 * - 普通员工与其他总部职能 403。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requirePermission } from "../auth/auth.middleware.js";
import {
  getCostReportHandler,
  getFundsDailyDetailsHandler,
  getFundsDailyHandler,
  getSalesReportHandler,
} from "./report.controller.js";

export const reportRouter: Router = Router();
reportRouter.use(authenticate, requirePasswordChanged);

reportRouter.get(
  "/sales",
  requirePermission(PERMISSIONS.REPORT_SALES_READ),
  getSalesReportHandler,
);
reportRouter.get(
  "/funds-daily",
  requirePermission(PERMISSIONS.REPORT_FUNDS_READ),
  getFundsDailyHandler,
);
reportRouter.get(
  "/funds-daily/details",
  requirePermission(PERMISSIONS.REPORT_FUNDS_READ),
  getFundsDailyDetailsHandler,
);
/** 成本分析：店外管理端只读，与 PAGE_VISIBILITY.reportCost 一一对应。 */
reportRouter.get("/cost", requirePermission(PERMISSIONS.REPORT_COST_READ), getCostReportHandler);
