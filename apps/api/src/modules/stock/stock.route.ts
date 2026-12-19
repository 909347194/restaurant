/** stock route：只做路径映射；全部挂在 authenticate + requirePasswordChanged 之后。 */
import { Router } from "express";
import { PAGE_ACCESS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requireRoles } from "../auth/auth.middleware.js";
import {
  adjustInventoryHandler,
  approvePurchaseHandler,
  createPurchaseHandler,
  getPurchaseHandler,
  listInventoryHandler,
  listInventoryMovementsHandler,
  listPurchasesHandler,
} from "./stock.controller.js";

export const stockRouter: Router = Router();
stockRouter.use(authenticate, requirePasswordChanged);

// 库存台账（读）：登录即可访问，数据范围由 resolveStoreScope 动态过滤（超管/财务跨店、门店本店）
stockRouter.get("/inventories", listInventoryHandler);
stockRouter.get("/inventory-movements", listInventoryMovementsHandler);
// B3 盘点调整（写）：仅超管 + 店长；财务只读，不参与盘账调整
stockRouter.post("/inventories/adjust", requireRoles(...PAGE_ACCESS.stockAdjust), adjustInventoryHandler);

// B1 采购单读：超管 + 店长 + 财务（只读审计追溯），数据范围 service 二次校验
stockRouter.get("/purchases", requireRoles(...PAGE_ACCESS.stockPurchasesRead), listPurchasesHandler);
stockRouter.get("/purchases/:id", requireRoles(...PAGE_ACCESS.stockPurchasesRead), getPurchaseHandler);
// 采购单写（建单/审核）：超管 + 店长，引用 PAGE_ACCESS 单一事实源
stockRouter.post("/purchases", requireRoles(...PAGE_ACCESS.stockPurchases), createPurchaseHandler);
stockRouter.post("/purchases/:id/approve", requireRoles(...PAGE_ACCESS.stockPurchases), approvePurchaseHandler);
