/**
 * session route：桌台会话（前厅开台/换桌/并台/结账/清台）。
 * 角色门槛与收银台共用 POS_ACCESS 单一事实源：
 * - 开台/换桌/并台：POS_ACCESS.floor（门店管理层 + 员工）；
 * - 结账/清台：POS_ACCESS.cashier（店长 + 经理）；
 * - 列表/详情：登录即可，按 store.scope 数据范围过滤（财务/超管可跨店只读）。
 */
import { Router } from "express";
import { PAGE_ACCESS, POS_ACCESS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requireRoles } from "../auth/auth.middleware.js";
import {
  closeTableSessionHandler,
  createTableSessionHandler,
  getTableSessionHandler,
  issueTableQrHandler,
  listTableSessionsHandler,
  mergeTableSessionHandler,
  openTableSessionByQrHandler,
  settleTableSessionHandler,
  updateTableSessionHandler,
} from "./table-session.controller.js";

export const tableSessionRouter: Router = Router();
tableSessionRouter.use(authenticate, requirePasswordChanged);

// 扫码开台（D11 P3）：签发走桌台档案配置门槛；验签开台与收银台开台同权限。
// 固定段 /qr 路由须在 /:id 之前注册，避免被动态段吃掉。
tableSessionRouter.get(
  "/qr/:storeId/tables/:tableId",
  requireRoles(...PAGE_ACCESS.diningTables),
  issueTableQrHandler,
);
tableSessionRouter.post("/qr", requireRoles(...POS_ACCESS.floor), openTableSessionByQrHandler);

tableSessionRouter.get("/", listTableSessionsHandler);
tableSessionRouter.post("/", requireRoles(...POS_ACCESS.floor), createTableSessionHandler);
tableSessionRouter.get("/:id", getTableSessionHandler);
tableSessionRouter.patch("/:id", requireRoles(...POS_ACCESS.floor), updateTableSessionHandler);
tableSessionRouter.post("/:id/merge", requireRoles(...POS_ACCESS.floor), mergeTableSessionHandler);
tableSessionRouter.post("/:id/settle", requireRoles(...POS_ACCESS.cashier), settleTableSessionHandler);
tableSessionRouter.post("/:id/close", requireRoles(...POS_ACCESS.cashier), closeTableSessionHandler);
