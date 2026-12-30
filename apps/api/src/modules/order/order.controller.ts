/** order controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { page, success } from "../../core/response/index.js";
import {
  backfillChannelTxnSchema,
  createOrderSchema,
  listOrdersQuerySchema,
  payOrderSchema,
  reprintOrderTicketSchema,
  setServedItemsSchema,
  updateOrderItemWeightSchema,
  updateOrderStatusSchema,
  voidOrderItemSchema,
} from "./order.schema.js";
import {
  backfillChannelTxnNo,
  createOrder,
  getOrder,
  listOrders,
  payOrder,
  printOrderPrecheck,
  reprintOrderTicket,
  setOrderItemsServed,
  updateOrderItemWeight,
  updateOrderStatus,
  voidOrderItem,
} from "./order.service.js";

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

export async function backfillChannelTxnHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await backfillChannelTxnNo(
      String(req.params.id),
      backfillChannelTxnSchema.parse(req.body),
    ),
  );
}

export async function updateOrderItemWeightHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await updateOrderItemWeight(
      String(req.params.id),
      String(req.params.itemId),
      updateOrderItemWeightSchema.parse(req.body),
    ),
  );
}

export async function voidOrderItemHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await voidOrderItem(
      String(req.params.id),
      String(req.params.itemId),
      voidOrderItemSchema.parse(req.body),
    ),
  );
}

/** 外带单标记/撤销菜品已上（App 现场外带详情） */
export async function setOrderItemsServedHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await setOrderItemsServed(String(req.params.id), setServedItemsSchema.parse(req.body)),
  );
}

export async function printPrecheckHandler(req: Request, res: Response): Promise<void> {
  success(res, await printOrderPrecheck(String(req.params.id)));
}

/** 收银台补打结账单 / 后厨单（新任务，票面标注补打、不开钱箱） */
export async function reprintOrderTicketHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await reprintOrderTicket(String(req.params.id), reprintOrderTicketSchema.parse(req.body)),
  );
}
