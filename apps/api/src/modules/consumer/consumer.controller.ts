/** consumer controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import {
  consumerCartAddSchema,
  consumerCartUpdateSchema,
  consumerOpIdQuerySchema,
  consumerQrResolveSchema,
  consumerSubmitOrderSchema,
} from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import { requireGuestContext } from "./consumer.auth.js";
import {
  buildConsumerMenu,
  buildConsumerSession,
  getConsumerPublicStore,
  listConsumerPublicStores,
  resolveConsumerQr,
} from "./consumer.service.js";
import {
  addConsumerCartItem,
  clearConsumerCart,
  getConsumerCart,
  removeConsumerCartItem,
  updateConsumerCartItem,
} from "./consumer-cart.service.js";
import { submitConsumerOrder } from "./consumer-order.service.js";

/** 公开接口：扫码解析（无员工/游客鉴权，靠桌码 HMAC 验签 + 门店配置校验） */
export async function resolveConsumerQrHandler(req: Request, res: Response): Promise<void> {
  const result = await resolveConsumerQr(consumerQrResolveSchema.parse(req.body));
  success(res, result, !result.needPartySize && result.created ? 201 : 200);
}

export async function listConsumerStoresHandler(_req: Request, res: Response): Promise<void> {
  success(res, await listConsumerPublicStores());
}

export async function getConsumerStoreHandler(req: Request, res: Response): Promise<void> {
  success(res, await getConsumerPublicStore(String(req.params.storeId)));
}

export async function getConsumerSessionHandler(_req: Request, res: Response): Promise<void> {
  const guest = requireGuestContext();
  success(res, await buildConsumerSession(guest.sessionId));
}

export async function getConsumerMenuHandler(_req: Request, res: Response): Promise<void> {
  const guest = requireGuestContext();
  success(res, await buildConsumerMenu(guest.storeId));
}

export async function getConsumerCartHandler(_req: Request, res: Response): Promise<void> {
  success(res, await getConsumerCart());
}

export async function addConsumerCartItemHandler(req: Request, res: Response): Promise<void> {
  success(res, await addConsumerCartItem(consumerCartAddSchema.parse(req.body)));
}

export async function updateConsumerCartItemHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await updateConsumerCartItem(String(req.params.id), consumerCartUpdateSchema.parse(req.body)),
  );
}

export async function removeConsumerCartItemHandler(req: Request, res: Response): Promise<void> {
  const { opId } = consumerOpIdQuerySchema.parse(req.query);
  success(res, await removeConsumerCartItem(String(req.params.id), opId));
}

export async function clearConsumerCartHandler(req: Request, res: Response): Promise<void> {
  const { opId } = consumerOpIdQuerySchema.parse(req.query);
  success(res, await clearConsumerCart(opId));
}

export async function submitConsumerOrderHandler(req: Request, res: Response): Promise<void> {
  success(res, await submitConsumerOrder(consumerSubmitOrderSchema.parse(req.body)), 201);
}
