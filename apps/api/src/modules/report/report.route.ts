/**
 * report route：独立前缀 /api/v1/reports，全部只读。
 * 每个路由单独挂 requireRoles，静态门槛来自 PAGE_ACCESS：
 * - 销售报表 / 资金日报：财务 / 超管 / 门店管理层；
 * - 数据范围由 resolveStoreScope 按组织子树锁定，指定他店由 assertStoreInScope 拦 403；
 * - 普通员工与其他总部职能 403。
 */
import { Router } from "express";
import { PAGE_ACCESS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requireRoles } from "../auth/auth.middleware.js";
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
  requireRoles(...PAGE_ACCESS.reportSales),
  getSalesReportHandler,
);
reportRouter.get(
  "/funds-daily",
  requireRoles(...PAGE_ACCESS.fundsDaily),
  getFundsDailyHandler,
);
reportRouter.get(
  "/funds-daily/details",
  requireRoles(...PAGE_ACCESS.fundsDaily),
  getFundsDailyDetailsHandler,
);
/** 成本分析：店外管理端只读，与 PAGE_VISIBILITY.reportCost 一一对应。 */
reportRouter.get("/cost", requireRoles(...PAGE_ACCESS.reportCost), getCostReportHandler);
