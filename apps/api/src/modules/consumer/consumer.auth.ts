/**
 * 顾客游客鉴权中间件：
 * - 只接受 GUEST_JWT_SECRET 签发且 typ="guest" 的令牌（员工 access token 因密钥/typ 不符被拒）；
 * - 校验令牌绑定的桌会话存在且属于同一门店；
 * - 写入 ALS 上下文（identityType="customer" / guestId / guestSessionId / storeId），不注入员工 userId/权限；
 * - 会话状态（OPEN/SETTLED/CLOSED）由具体 service 按读写语义判定，读接口允许查看已结束状态。
 */
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "@restaurant/shared";
import { verifyGuestToken } from "../../core/auth/guest-jwt.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { sessionRepo } from "../session/table-session.repo.js";

export interface GuestSessionInfo {
  guestId: string;
  storeId: string;
  sessionId: string;
}

export async function authenticateGuest(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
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
  const ctx = getContext();
  ctx.identityType = "customer";
  ctx.guestId = claims.sub;
  ctx.guestSessionId = session.id;
  ctx.storeId = session.storeId;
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
  };
}
