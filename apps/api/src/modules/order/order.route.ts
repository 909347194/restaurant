/** order route：只做路径映射，不写逻辑（route 与 controller 保持分离）。 */
import { Router } from "express";
import { authenticate, requirePasswordChanged } from "../auth/auth.middleware.js";
import {
  createOrderHandler,
  getOrderHandler,
  listOrdersHandler,
  payOrderHandler,
  updateOrderStatusHandler,
} from "./order.controller.js";

export const orderRouter: Router = Router();
// 挂在 /api/v1 前缀下；所有订单接口需登录且已改初始密码（与 store 路由一致）
orderRouter.use(authenticate, requirePasswordChanged);

orderRouter.post("/", createOrderHandler);
orderRouter.get("/", listOrdersHandler);
orderRouter.get("/:id", getOrderHandler);
// 收款走专用接口，强制审计字段；通用状态接口不接受 PAID
orderRouter.post("/:id/pay", payOrderHandler);
orderRouter.patch("/:id/status", updateOrderStatusHandler);
