/** order route：只做路径映射，不写逻辑（route 与 controller 保持分离）。 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requirePermission } from "../auth/auth.middleware.js";
import {
  backfillChannelTxnHandler,
  createOrderHandler,
  getOrderHandler,
  listOrdersHandler,
  payOrderHandler,
  printPrecheckHandler,
  reprintOrderTicketHandler,
  setOrderItemsServedHandler,
  updateOrderItemWeightHandler,
  updateOrderStatusHandler,
  voidOrderItemHandler,
} from "./order.controller.js";

export const orderRouter: Router = Router();
// 挂在 /api/v1 前缀下；所有订单接口需登录且已改初始密码（与 store 路由一致）
orderRouter.use(authenticate, requirePasswordChanged);

orderRouter.post("/", createOrderHandler);
orderRouter.get("/", listOrdersHandler);
orderRouter.get("/:id", getOrderHandler);
// 收款走专用接口，强制审计字段；通用状态接口不接受 PAID
orderRouter.post("/:id/pay", payOrderHandler);
// 对账清单补录渠道流水号：日结写门槛 / 售后写门槛任一命中（当前 = 超管 + 店长）；
// 门店范围与日结锁定闸门在 service 内再校验（日结锁定后 409）
orderRouter.patch(
  "/:id/channel-txn-no",
  requirePermission(PERMISSIONS.SETTLEMENT_LOCK, PERMISSIONS.ORDER_ADJUST_WRITE),
  backfillChannelTxnHandler,
);
// 预结单（未收款对账单）：与收款同线，收银写权限；不打支付信息、不开钱箱
orderRouter.post("/:id/precheck-print", requirePermission(PERMISSIONS.POS_CASHIER_WRITE), printPrecheckHandler);
// 收银台补打结账单 / 后厨单：收银现场作业（收银写权限），不走打印管理（print:manage 仅店长/超管）
orderRouter.post(
  "/:id/reprint-ticket",
  requirePermission(PERMISSIONS.POS_CASHIER_WRITE),
  reprintOrderTicketHandler,
);
orderRouter.patch("/:id/status", updateOrderStatusHandler);
// 外带单上菜标记/撤销：前厅现场作业，与桌台上菜同一权限；服务层限定仅 TAKEOUT
orderRouter.patch(
  "/:id/served-items",
  requirePermission(PERMISSIONS.POS_FLOOR_WRITE),
  setOrderItemsServedHandler,
);
// 称重菜录入金额：顾客下称重菜后由员工称重并填写金额（前厅/收银现场作业）
orderRouter.patch(
  "/:id/items/:itemId/weight",
  requirePermission(PERMISSIONS.POS_FLOOR_WRITE, PERMISSIONS.POS_CASHIER_WRITE),
  updateOrderItemWeightHandler,
);
// 未收款订单行级退菜（划菜）：前厅操作（pos:floor:write：门店管理层 + 员工），后端另校验仅 CREATED 单可划
orderRouter.post(
  "/:id/items/:itemId/void",
  requirePermission(PERMISSIONS.POS_FLOOR_WRITE),
  voidOrderItemHandler,
);
