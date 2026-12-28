/**
 * 顾客鉴权中间件（两套令牌互相隔离）：
 * - authenticateGuest：只接受 GUEST_JWT_SECRET 签发且 typ="guest" 的会话令牌，校验桌会话存在且同店；
 *   可选 mid（会员绑定，会员被停用/删除时自动忽略）与 channel（默认 H5）；
 * - authenticateMember：只接受 CUSTOMER_MEMBER_JWT_SECRET 签发且 typ="member" 的账号令牌，校验会员 ACTIVE；
 * - 两者都只写 ALS 的顾客字段，绝不注入员工 userId/权限；会话状态由 service 按读写语义判定。
 */
import type { NextFunction, Request, Response } from "express";
import {
  CONSUMER_DEFAULT_CLIENT_PLATFORM,
  ERROR_CODES,
  type ConsumerClientPlatform,
} from "@restaurant/shared";
import {
  verifyGuestToken,
  verifyStoreInquiryToken,
  type GuestTokenClaims,
} from "../../core/auth/guest-jwt.js";
import { verifyMemberToken } from "../../core/auth/member-jwt.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { sessionRepo } from "../session/table-session.repo.js";
import { guestChatStore } from "../guest-chat/guest-chat.store.js";
import { consumerMemberRepo } from "./consumer-member.repo.js";

export interface GuestSessionInfo {
  guestId: string;
  storeId: string;
  sessionId: string;
  memberId?: string;
  channel: ConsumerClientPlatform;
  /** 代客员工（员工换票兑换来的令牌才有）：订单归该员工、免门店扫码总开关 */
  staff?: { id: string; name: string };
}

function bearerToken(header: string | undefined): string {
  return header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
}

/** 从 Authorization 解析可选游客令牌（无效/过期返回 null；登录/登出/扫码用） */
export function optionalGuestClaimsFromAuthorization(
  header: string | undefined,
): GuestTokenClaims | null {
  const token = bearerToken(header);
  return token ? verifyGuestToken(token) : null;
}

/** 从 Authorization 解析可选会员令牌的 memberId（扫码/登录带入身份；无效返回 null） */
export function optionalMemberIdFromAuthorization(header: string | undefined): string | null {
  const token = bearerToken(header);
  if (!token) return null;
  return verifyMemberToken(token)?.sub ?? null;
}

export async function authenticateGuest(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = bearerToken(req.headers.authorization);
  if (!token) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请重新扫码进入", 401);
  }
  const claims = verifyGuestToken(token);
  if (!claims) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "页面已过期，请重新扫码", 401);
  }
  const session = await sessionRepo.findById(claims.sessionId);
  if (!session || session.storeId !== claims.storeId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "桌台会话不存在或已失效，请重新扫码", 401);
  }
  // mid 仅在会员仍为 ACTIVE 时生效：会员被停用/删除后会话仍可游客点单，但不再归到会员名下
  const member = claims.mid ? await consumerMemberRepo.findById(claims.mid) : null;
  const activeMemberId = member?.status === "ACTIVE" ? member.id : undefined;

  const ctx = getContext();
  ctx.identityType = "customer";
  ctx.guestId = claims.sub;
  ctx.guestSessionId = session.id;
  ctx.storeId = session.storeId;
  ctx.memberId = activeMemberId;
  ctx.guestChannel = claims.channel ?? CONSUMER_DEFAULT_CLIENT_PLATFORM;
  // 代客身份只从令牌取，且必须是 UUID 形状的 staffId（令牌被篡改也过不了验签）
  if (claims.staffId && claims.staffName) {
    ctx.guestStaffId = claims.staffId;
    ctx.guestStaffName = claims.staffName;
  }
  next();
}

/** 会员账号令牌鉴权：只用于「我的」「我的订单」，不能用于点单（点单仍走 authenticateGuest） */
export async function authenticateMember(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = bearerToken(req.headers.authorization);
  if (!token) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
  }
  const claims = verifyMemberToken(token);
  if (!claims) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "登录已过期，请重新登录", 401);
  }
  const member = await consumerMemberRepo.findById(claims.sub);
  if (!member) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "登录已过期，请重新登录", 401);
  }
  if (member.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "账号已停用，请联系门店", 403);
  }
  const ctx = getContext();
  ctx.identityType = "customer";
  ctx.memberId = member.id;
  ctx.storeId = undefined;
  next();
}

/** 从上下文取当前游客会话（service 层用；缺失即 401，防止漏挂中间件时越权） */
export function requireGuestContext(): GuestSessionInfo {
  const ctx = getContext();
  if (ctx.identityType !== "customer" || !ctx.guestId || !ctx.guestSessionId || !ctx.storeId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请重新扫码进入", 401);
  }
  return {
    guestId: ctx.guestId,
    storeId: ctx.storeId,
    sessionId: ctx.guestSessionId,
    memberId: ctx.memberId,
    channel: ctx.guestChannel ?? CONSUMER_DEFAULT_CLIENT_PLATFORM,
    ...(ctx.guestStaffId && ctx.guestStaffName
      ? { staff: { id: ctx.guestStaffId, name: ctx.guestStaffName } }
      : {}),
  };
}

/** 从上下文取当前会员（账号令牌鉴权后；缺失即 401） */
export function requireMemberContext(): { memberId: string } {
  const ctx = getContext();
  if (ctx.identityType !== "customer" || !ctx.memberId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
  }
  return { memberId: ctx.memberId };
}


export interface StoreInquirySessionInfo {
  guestId: string;
  storeId: string;
  threadId: string;
  memberId?: string;
  channel: ConsumerClientPlatform;
}

/**
 * 门店咨询鉴权：只接受 typ=store_inquiry 的 30 天咨询令牌。
 * 校验线程存在、同店且 scope=STORE；不注入 guestSessionId，因此无法访问点单/桌会话接口。
 */
export async function authenticateStoreInquiry(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = bearerToken(req.headers.authorization);
  if (!token) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请先联系门店", 401);
  }
  const claims = verifyStoreInquiryToken(token);
  if (!claims) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "咨询已过期，请重新联系门店", 401);
  }
  const meta = await guestChatStore.getSessionMeta(claims.threadId);
  if (!meta || meta.storeId !== claims.storeId || meta.scope !== "STORE") {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "咨询已过期，请重新联系门店", 401);
  }
  const member = claims.mid ? await consumerMemberRepo.findById(claims.mid) : null;
  const ctx = getContext();
  ctx.identityType = "customer";
  ctx.guestId = claims.sub;
  ctx.storeId = claims.storeId;
  ctx.guestInquiryThreadId = claims.threadId;
  ctx.memberId = member?.status === "ACTIVE" ? member.id : undefined;
  ctx.guestChannel = claims.channel ?? CONSUMER_DEFAULT_CLIENT_PLATFORM;
  next();
}

export function requireStoreInquiryContext(): StoreInquirySessionInfo {
  const ctx = getContext();
  if (ctx.identityType !== "customer" || !ctx.guestId || !ctx.guestInquiryThreadId || !ctx.storeId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请先联系门店", 401);
  }
  return {
    guestId: ctx.guestId,
    storeId: ctx.storeId,
    threadId: ctx.guestInquiryThreadId,
    memberId: ctx.memberId,
    channel: ctx.guestChannel ?? CONSUMER_DEFAULT_CLIENT_PLATFORM,
  };
}
