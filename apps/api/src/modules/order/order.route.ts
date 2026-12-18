/** order route：只做路径映射，不写逻辑（route 与 controller 保持分离）。 */
import { Router } from "express";
import { createOrderHandler } from "./order.controller.js";

export const orderRouter: Router = Router();
// TODO: requirePermission("order:write") 在 core/auth 就绪后挂上
orderRouter.post("/", createOrderHandler);
