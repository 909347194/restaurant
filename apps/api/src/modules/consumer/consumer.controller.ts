/** consumer controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import {
  consumerAnalyticsBatchSchema,
  consumerCallStaffSchema,
  consumerCartAddSchema,
  consumerCartUpdateSchema,
  consumerEntryExchangeInputSchema,
  consumerLoginSchema,
  consumerMemberOrdersQuerySchema,
  consumerOpIdQuerySchema,
  consumerQrResolveSchema,
  consumerSessionPartySizeUpdateSchema,
  consumerSubmitOrderSchema,
} from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import {
  optionalGuestClaimsFromAuthorization,
  optionalMemberIdFromAuthorization,
  requireGuestContext,
  requireMemberContext,
} from "./consumer.auth.js";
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
import { exchangeConsumerEntryTicket } from "./consumer-entry.service.js";
import {
  callConsumerStaff,
  trackConsumerEvents,
  updateConsumerPartySize,
} from "./consumer-experience.service.js";
import {
  getConsumerMember,
  listConsumerMemberOrders,
  loginConsumerMember,
  logoutConsumerMember,
} from "./consumer-member.service.js";

/**
 * 公开接口：员工换票兑换（H5 `/entry` 打开即调）。
 * 验签 + 一次性消费 + 会话仍 OPEN 后才签发带代客身份的游客凭证；无需任何既有令牌。
 */
export async function exchangeConsumerEntryTicketHandler(
  req: Request,
  res: Response,
): Promise<void> {
  success(res, await exchangeConsumerEntryTicket(consumerEntryExchangeInputSchema.parse(req.body)));
}

/** 公开接口：扫码解析（无员工/游客鉴权，靠桌码 HMAC 验签 + 门店配置校验） */
export async function resolveConsumerQrHandler(req: Request, res: Response): Promise<void> {
  const memberId = optionalMemberIdFromAuthorization(req.headers.authorization);
  const result = await resolveConsumerQr(consumerQrResolveSchema.parse(req.body), memberId);
  success(res, result, !result.needPartySize && result.created ? 201 : 200);
}

/** 会员登录（公开 + 限流）：携带可选会话令牌时同时重签带 mid 的会话令牌 */
export async function loginConsumerHandler(req: Request, res: Response): Promise<void> {
  const guestClaims = optionalGuestClaimsFromAuthorization(req.headers.authorization);
  success(res, await loginConsumerMember(consumerLoginSchema.parse(req.body), guestClaims));
}

/** 会员登出（公开）：如带有效会话令牌，返回不带 mid 的新会话令牌，桌会话/购物车保持有效 */
export async function logoutConsumerHandler(req: Request, res: Response): Promise<void> {
  const guestClaims = optionalGuestClaimsFromAuthorization(req.headers.authorization);
  success(res, await logoutConsumerMember(guestClaims));
}

export async function getConsumerMeHandler(_req: Request, res: Response): Promise<void> {
  const { memberId } = requireMemberContext();
  success(res, await getConsumerMember(memberId));
}

export async function listConsumerMemberOrdersHandler(req: Request, res: Response): Promise<void> {
  const { memberId } = requireMemberContext();
  success(
    res,
    await listConsumerMemberOrders(memberId, consumerMemberOrdersQuerySchema.parse(req.query)),
  );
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

/** 同桌修改用餐人数（OPEN 会话；广播给同桌刷新） */
export async function updateConsumerPartySizeHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateConsumerPartySize(consumerSessionPartySizeUpdateSchema.parse(req.body)));
}

/** 呼叫服务员（落库 + 门店员工实时提醒，同会话 30 秒去重） */
export async function callConsumerStaffHandler(req: Request, res: Response): Promise<void> {
  const result = await callConsumerStaff(consumerCallStaffSchema.parse(req.body ?? {}));
  success(res, result, result.deduped ? 200 : 201);
}

/** 最小埋点事件上报（公开限流；携带游客令牌时由服务端关联门店/会话上下文） */
export async function trackConsumerEventsHandler(req: Request, res: Response): Promise<void> {
  const batch = consumerAnalyticsBatchSchema.parse(req.body);
  const guestClaims = optionalGuestClaimsFromAuthorization(req.headers.authorization);
  const memberId = optionalMemberIdFromAuthorization(req.headers.authorization);
  success(res, await trackConsumerEvents(batch, { guestClaims, memberId }));
}
