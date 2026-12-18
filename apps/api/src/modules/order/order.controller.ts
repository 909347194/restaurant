/** order controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { createOrderSchema } from "./order.schema.js";
import { createOrder } from "./order.service.js";
import { success } from "../../core/response/index.js";

export async function createOrderHandler(req: Request, res: Response): Promise<void> {
  const input = createOrderSchema.parse(req.body);
  const order = await createOrder(input);
  success(res, order, 201);
}
