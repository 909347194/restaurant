/**
 * session route：桌台会话（前厅开台/换桌/并台/结账/清台 + 扫码开台）。
 * 权限码与收银台共用 RBAC 单一事实源（PERMISSIONS ↔ POS_ACCESS 映射）：
 * - 开台/换桌/并台/扫码开台：pos:floor:write；
 * - 结账/清台：pos:cashier:write；
 * - 桌码签发：table:config:write（桌台档案配置门槛）；
 * - 列表/详情：登录即可，按 store.scope 数据范围过滤（财务/超管可跨店只读）。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import {
  authenticate,
  requirePasswordChanged,
  requirePermission,
} from "../auth/auth.middleware.js";
import {
  closeTableSessionHandler,
  createTableSessionHandler,
  getTableSessionHandler,
  issueTableQrHandler,
  issueTableSessionEntryTicketHandler,
  listTableSessionsHandler,
  mergeTableSessionHandler,
  openTableSessionByQrHandler,
  reopenTableSessionHandler,
  setTableSessionItemsServedHandler,
  setTableSessionKitchenHoldHandler,
  settleTableSessionHandler,
  updateTableSessionHandler,
} from "./table-session.controller.js";

export const tableSessionRouter: Router = Router();
tableSessionRouter.use(authenticate, requirePasswordChanged);

// 扫码开台（D11 P3）：签发走桌台档案配置门槛；验签开台与收银台开台同权限。
// 固定段 /qr 路由须在 /:id 之前注册，避免被动态段吃掉。
tableSessionRouter.get(
  "/qr/:storeId/tables/:tableId",
  requirePermission(PERMISSIONS.TABLE_CONFIG_WRITE),
  issueTableQrHandler,
  issueTableSessionEntryTicketHandler,
);
tableSessionRouter.post(
  "/qr",
  requirePermission(PERMISSIONS.POS_FLOOR_WRITE),
  openTableSessionByQrHandler,
);

tableSessionRouter.get("/", listTableSessionsHandler);
tableSessionRouter.post(
  "/",
  requirePermission(PERMISSIONS.POS_FLOOR_WRITE),
  createTableSessionHandler,
);
tableSessionRouter.get("/:id", getTableSessionHandler);

// 员工代客点单换票：前厅写权限；会话须 OPEN（已结账待清台 409，提示先重新开台）。
tableSessionRouter.post(
  "/:id/entry-ticket",
  requirePermission(PERMISSIONS.POS_FLOOR_WRITE),
  issueTableSessionEntryTicketHandler,
);
tableSessionRouter.patch(
  "/:id",
  requirePermission(PERMISSIONS.POS_FLOOR_WRITE),
  updateTableSessionHandler,
);
// 上菜标记 / 撤销：前厅现场作业（pos:floor:write，门店普通员工到店长/厨师长均可；总部只读无此码）
tableSessionRouter.patch(
  "/:id/served-items",
  requirePermission(PERMISSIONS.POS_FLOOR_WRITE),
  setTableSessionItemsServedHandler,
);
// 整桌等叫 / 叫起：员工最终决定，订单级记录（pos:floor:write）
tableSessionRouter.patch(
  "/:id/kitchen-hold",
  requirePermission(PERMISSIONS.POS_FLOOR_WRITE),
  setTableSessionKitchenHoldHandler,
);
tableSessionRouter.post(
  "/:id/merge",
  requirePermission(PERMISSIONS.POS_FLOOR_WRITE),
  mergeTableSessionHandler,
);
tableSessionRouter.post(
  "/:id/settle",
  requirePermission(PERMISSIONS.POS_CASHIER_WRITE),
  settleTableSessionHandler,
);
tableSessionRouter.post(
  "/:id/close",
  requirePermission(PERMISSIONS.POS_CASHIER_WRITE),
  closeTableSessionHandler,
);
// 结账后加菜：待清台（SETTLED）重新打开为用餐中（OPEN）——前厅操作（pos:floor:write），
// 加完菜按正常流程重新收款 + 结账；已清台（CLOSED）不可重开
tableSessionRouter.post(
  "/:id/reopen",
  requirePermission(PERMISSIONS.POS_FLOOR_WRITE),
  reopenTableSessionHandler,
);
