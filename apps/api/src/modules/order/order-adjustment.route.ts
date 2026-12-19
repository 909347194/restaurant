/**
 * 售后调整路由：静态角色门槛来自 PAGE_ACCESS（财务 + 超管）。
 * 数据范围仍由 service 的 resolveStoreScope 按门店归属过滤。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requirePermission } from "../auth/auth.middleware.js";
import { createOrderAdjustmentHandler, listOrderAdjustmentsHandler } from "./order-adjustment.controller.js";

export const orderAdjustmentRouter: Router = Router();
orderAdjustmentRouter.use(
  authenticate,
  requirePasswordChanged,
  requirePermission(PERMISSIONS.ORDER_ADJUST_WRITE),
);

orderAdjustmentRouter.post("/", createOrderAdjustmentHandler);
orderAdjustmentRouter.get("/", listOrderAdjustmentsHandler);
