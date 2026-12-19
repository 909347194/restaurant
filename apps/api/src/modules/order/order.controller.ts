/** order controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { page, success } from "../../core/response/index.js";
import {
  createOrderSchema,
  listOrdersQuerySchema,
  payOrderSchema,
  updateOrderStatusSchema,
} from "./order.schema.js";
import { createOrder, getOrder, listOrders, payOrder, updateOrderStatus } from "./order.service.js";

export async function createOrderHandler(req: Request, res: Response): Promise<void> {
  success(res, await createOrder(createOrderSchema.parse(req.body)), 201);
}

export async function listOrdersHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listOrders(listOrdersQuerySchema.parse(req.query));
  page(res, list, total);
}

export async function getOrderHandler(req: Request, res: Response): Promise<void> {
  success(res, await getOrder(String(req.params.id)));
}

export async function updateOrderStatusHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await updateOrderStatus(String(req.params.id), updateOrderStatusSchema.parse(req.body)),
  );
}

export async function payOrderHandler(req: Request, res: Response): Promise<void> {
  success(res, await payOrder(String(req.params.id), payOrderSchema.parse(req.body)));
}
