/**
 * 售后调整路由：
 * - 列表 GET：静态门槛 order:adjust:write（财务 + 超管），与管理端售后调整页 PAGE_ACCESS.orderAdjustments 对齐；
 * - 登记 POST：order:adjust:write（财务/超管）或 pos:cashier:write（店长/经理，收银台现场对已收款订单退菜/退款），
 *   任一命中即放行——门店现场退菜必须有受控通道，避免退款只能账外走现金。
 * 数据范围仍由 service 的 resolveStoreScope 按门店归属过滤（门店线只能处理本店订单，财务/超管可跨店）。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requirePermission } from "../auth/auth.middleware.js";
import {
  createOrderAdjustmentHandler,
  dailyAdjustmentSummaryHandler,
  listOrderAdjustmentsHandler,
} from "./order-adjustment.controller.js";

export const orderAdjustmentRouter: Router = Router();
orderAdjustmentRouter.use(authenticate, requirePasswordChanged);

orderAdjustmentRouter.post(
  "/",
  requirePermission(PERMISSIONS.ORDER_ADJUST_WRITE, PERMISSIONS.POS_CASHIER_WRITE),
  createOrderAdjustmentHandler,
);
orderAdjustmentRouter.get(
  "/",
  requirePermission(PERMISSIONS.ORDER_ADJUST_WRITE),
  listOrderAdjustmentsHandler,
);
/** 当班资金预警汇总：收银线（店长/经理）与财务/超管均可读，数据范围仍由 service 锁定。 */
orderAdjustmentRouter.get(
  "/daily-summary",
  requirePermission(PERMISSIONS.POS_CASHIER_WRITE, PERMISSIONS.ORDER_ADJUST_WRITE),
  dailyAdjustmentSummaryHandler,
);
