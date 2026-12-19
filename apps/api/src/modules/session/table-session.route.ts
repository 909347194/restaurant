/**
 * session route：桌台会话（前厅开台/换桌/并台/结账/清台）。
 * 角色门槛与收银台共用 POS_ACCESS 单一事实源：
 * - 开台/换桌/并台：POS_ACCESS.floor（门店管理层 + 员工）；
 * - 结账/清台：POS_ACCESS.cashier（店长 + 经理）；
 * - 列表/详情：登录即可，按 store.scope 数据范围过滤（财务/超管可跨店只读）。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requirePermission } from "../auth/auth.middleware.js";
import {
  closeTableSessionHandler,
  createTableSessionHandler,
  getTableSessionHandler,
  issueTableQrCodeHandler,
  listTableSessionsHandler,
  mergeTableSessionHandler,
  qrOpenTableSessionHandler,
  settleTableSessionHandler,
  updateTableSessionHandler,
} from "./table-session.controller.js";

export const tableSessionRouter: Router = Router();
tableSessionRouter.use(authenticate, requirePasswordChanged);

tableSessionRouter.get("/", listTableSessionsHandler);
tableSessionRouter.post("/", requirePermission(PERMISSIONS.POS_FLOOR_WRITE), createTableSessionHandler);
// 扫码开台（D11）：验签失败 403；同桌已有占用会话直接返回既有会话（created=false）
tableSessionRouter.post("/qr", requirePermission(PERMISSIONS.POS_FLOOR_WRITE), qrOpenTableSessionHandler);
// 桌码发放（管理端桌台页「桌码」）：签名桌码由服务端签发，客户端不自算
tableSessionRouter.get(
  "/qr/:storeId/tables/:tableId",
  requirePermission(PERMISSIONS.TABLE_CONFIG_WRITE),
  issueTableQrCodeHandler,
);
tableSessionRouter.get("/:id", getTableSessionHandler);
tableSessionRouter.patch("/:id", requirePermission(PERMISSIONS.POS_FLOOR_WRITE), updateTableSessionHandler);
tableSessionRouter.post("/:id/merge", requirePermission(PERMISSIONS.POS_FLOOR_WRITE), mergeTableSessionHandler);
tableSessionRouter.post("/:id/settle", requirePermission(PERMISSIONS.POS_CASHIER_WRITE), settleTableSessionHandler);
tableSessionRouter.post("/:id/close", requirePermission(PERMISSIONS.POS_CASHIER_WRITE), closeTableSessionHandler);
