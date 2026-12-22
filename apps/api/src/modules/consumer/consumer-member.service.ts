/**
 * 顾客会员服务（小程序 M3）：
 * - 微信登录：code → openid → 建/取会员 → 签发账号令牌；若带当前桌会话令牌，重签带 mid 的会话令牌；
 * - 登出：重签不带 mid 的会话令牌，桌会话与共享购物车保持有效；
 * - 我的 / 我的订单：仅账号令牌可用，历史订单只返回本人订单（跨桌跨店）。
 * 本期不做会员折扣、积分、优惠券、储值；登录不改变点单价格与流程。
 */
import {
  ERROR_CODES,
  type ConsumerLoginInput,
  type ConsumerLoginResult,
  type ConsumerLogoutResult,
  type ConsumerMember,
  type ConsumerMemberOrder,
  type ConsumerMemberOrderPage,
  type ConsumerMemberOrdersQuery,
} from "@restaurant/shared";
import { signGuestToken, type GuestTokenClaims } from "../../core/auth/guest-jwt.js";
import { signMemberToken } from "../../core/auth/member-jwt.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { adjustmentRepo } from "../order/order-adjustment.repo.js";
import { orderRepo } from "../order/order.repo.js";
import { sessionRepo } from "../session/table-session.repo.js";
import {
  consumerMemberRepo,
  type MemberIdentityWithMember,
} from "./consumer-member.repo.js";
import { exchangeWechatCode, wechatMiniAppId } from "./consumer-wechat.provider.js";
import type { ConsumerMemberRow } from "./consumer.table.js";

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function toConsumerMember(row: ConsumerMemberRow): ConsumerMember {
  return {
    id: row.id,
    status: row.status as ConsumerMember["status"],
    nickname: row.nickname,
    avatarUrl: row.avatarUrl,
    createdAt: row.createdAt.toISOString(),
  };
}

/** 重新签发会话令牌（保留游客标识/桌会话/渠道/代客员工身份；memberId 传入 null 即清除绑定） */
async function reissueGuestToken(
  claims: GuestTokenClaims,
  memberId: string | null,
): Promise<{ token: string; expiresAt: string } | null> {
  const session = await sessionRepo.findById(claims.sessionId);
  if (!session || session.storeId !== claims.storeId) return null;
  return signGuestToken({
    guestId: claims.sub,
    storeId: claims.storeId,
    sessionId: claims.sessionId,
    memberId,
    channel: claims.channel ?? "H5",
    // 代客凭证登录/登出会员后仍是一次代客操作：丢了 staff 声明会把 STAFF 单记成顾客自助单
    staff:
      claims.staffId && claims.staffName ? { id: claims.staffId, name: claims.staffName } : null,
  });
}

export async function loginConsumerMember(
  input: ConsumerLoginInput,
  guestClaims: GuestTokenClaims | null,
): Promise<ConsumerLoginResult> {
  if (input.provider !== "WECHAT") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "当前仅支持微信登录", 400);
  }

  const wechat = await exchangeWechatCode(input.code);
  const appId = wechatMiniAppId();
  const provider = "WECHAT" as const;

  let found: MemberIdentityWithMember | null = await consumerMemberRepo.findIdentityWithMember(
    provider,
    appId,
    wechat.openId,
  );
  if (!found) {
    try {
      found = await consumerMemberRepo.createWithIdentity({
        provider,
        appId,
        openId: wechat.openId,
        unionId: wechat.unionId,
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      found = await consumerMemberRepo.findIdentityWithMember(provider, appId, wechat.openId);
      if (!found) throw err;
    }
  }

  if (found.member.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "账号已停用，请联系门店", 403);
  }

  const touched =
    (await consumerMemberRepo.touchLogin(found.member.id, found.identity.id, wechat.unionId)) ??
    found.member;
  const memberToken = signMemberToken({ memberId: touched.id, provider });

  let guestToken: string | null = null;
  let guestExpiresAt: string | null = null;
  if (guestClaims) {
    const reissued = await reissueGuestToken(guestClaims, touched.id);
    if (reissued) {
      guestToken = reissued.token;
      guestExpiresAt = reissued.expiresAt;
    }
  }

  return {
    memberToken: memberToken.token,
    memberExpiresAt: memberToken.expiresAt,
    member: toConsumerMember(touched),
    guestToken,
    guestExpiresAt,
  };
}

export async function logoutConsumerMember(
  guestClaims: GuestTokenClaims | null,
): Promise<ConsumerLogoutResult> {
  if (!guestClaims) return { guestToken: null, guestExpiresAt: null };
  const reissued = await reissueGuestToken(guestClaims, null);
  if (!reissued) return { guestToken: null, guestExpiresAt: null };
  return { guestToken: reissued.token, guestExpiresAt: reissued.expiresAt };
}

export async function getConsumerMember(memberId: string): Promise<ConsumerMember> {
  const member = await consumerMemberRepo.findById(memberId);
  if (!member || member.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "登录已过期，请重新登录", 401);
  }
  return toConsumerMember(member);
}

export async function listConsumerMemberOrders(
  memberId: string,
  query: ConsumerMemberOrdersQuery,
): Promise<ConsumerMemberOrderPage> {
  const { rows, total } = await consumerMemberRepo.listOrdersByMember(
    memberId,
    query.page,
    query.pageSize,
  );
  const orderIds = rows.map((r) => r.order.id);
  const [itemsMap, adjustmentsMap] = await Promise.all([
    orderRepo.listItemsByOrderIds(orderIds),
    adjustmentRepo.listByOrderIds(orderIds),
  ]);

  const items: ConsumerMemberOrder[] = rows.map(({ order, storeName }) => {
    const itemRows = itemsMap.get(order.id) ?? [];
    const adjustments = adjustmentsMap.get(order.id) ?? [];
    const adjustmentAmount = money(
      adjustments.reduce((sum, a) => sum + Number(a.amount), 0),
    );
    const totalAmount = money(Number(order.totalAmount));
    const cancelled = order.status === "CANCELLED";
    const netAmount = cancelled ? 0 : money(Math.max(0, totalAmount - adjustmentAmount));
    const paidAmount =
      !cancelled && ["PAID", "PREPARING", "COMPLETED"].includes(order.status) ? netAmount : 0;
    const unpaidAmount = !cancelled && order.status === "CREATED" ? netAmount : 0;
    return {
      orderId: order.id,
      orderNo: order.orderNo,
      storeId: order.storeId,
      storeName,
      tableNo: order.tableNo,
      status: order.status as ConsumerMemberOrder["status"],
      totalAmount,
      netAmount,
      paidAmount,
      unpaidAmount,
      paymentMethod: order.paymentMethod as ConsumerMemberOrder["paymentMethod"],
      source: order.source as ConsumerMemberOrder["source"],
      itemCount: itemRows.reduce((sum, it) => sum + it.quantity, 0),
      items: itemRows.map((it) => ({ goodsName: it.goodsName, quantity: it.quantity })),
      createdAt: order.createdAt.toISOString(),
      paidAt: order.paidAt ? order.paidAt.toISOString() : null,
    };
  });

  return {
    items,
    page: query.page,
    pageSize: query.pageSize,
    total,
    hasMore: query.page * query.pageSize < total,
  };
}
