/** stock route：只做路径映射；全部挂在 authenticate + requirePasswordChanged 之后。 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requirePermission } from "../auth/auth.middleware.js";
import {
  approvePurchaseHandler,
  createInventoryCountHandler,
  createPurchaseHandler,
  getInventoryCountHandler,
  getPurchaseHandler,
  listInventoryCountsHandler,
  listInventoryHandler,
  listInventoryMovementsHandler,
  listPurchasesHandler,
  reviewInventoryCountHandler,
} from "./stock.controller.js";

export const stockRouter: Router = Router();
stockRouter.use(authenticate, requirePasswordChanged);

// 库存台账（读）：登录即可访问，数据范围由 resolveStoreScope 动态过滤（超管/财务跨店、门店本店）
stockRouter.get("/inventories", listInventoryHandler);
stockRouter.get("/inventory-movements", listInventoryMovementsHandler);
// 盘点单（迁移 0047）：录入在桌面工作台（店长/经理/厨师长）、核对在管理端 web；同用 stock:adjust:write。
// 读与库存台账同口径（登录即可 + 数据范围过滤），写与核对都要求 stock:adjust:write（财务只读，不参与盘账）。
stockRouter.get("/inventory-counts", listInventoryCountsHandler);
stockRouter.get("/inventory-counts/:id", getInventoryCountHandler);
stockRouter.post(
  "/inventory-counts",
  requirePermission(PERMISSIONS.STOCK_ADJUST_WRITE),
  createInventoryCountHandler,
);
stockRouter.post(
  "/inventory-counts/:id/review",
  requirePermission(PERMISSIONS.STOCK_ADJUST_WRITE),
  reviewInventoryCountHandler,
);

// B1 采购单读：超管 + 门店管理层 + 财务（只读审计追溯），数据范围 service 二次校验
stockRouter.get("/purchases", requirePermission(PERMISSIONS.STOCK_PURCHASE_READ), listPurchasesHandler);
stockRouter.get("/purchases/:id", requirePermission(PERMISSIONS.STOCK_PURCHASE_READ), getPurchaseHandler);
// 采购单写：建单在桌面工作台（门店管理层收集），审核入库在管理端 web（核对）；同用 stock:purchase:write
stockRouter.post("/purchases", requirePermission(PERMISSIONS.STOCK_PURCHASE_WRITE), createPurchaseHandler);
stockRouter.post("/purchases/:id/approve", requirePermission(PERMISSIONS.STOCK_PURCHASE_WRITE), approvePurchaseHandler);
