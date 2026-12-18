/**
 * 鉴权中间件：
 * - authenticate：解析 Bearer access token → 校验签名/有效期 → 查员工当前状态与 tokenVersion
 *   → 写入 ALS 上下文（userId / identityType / storeId / roles）；
 * - requireRoles：按角色放行（角色权限取并集），无权限抛 403。
 */
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, type RoleCode } from "@restaurant/shared";
import { verifyAccessToken } from "../../core/auth/jwt.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
// 直连 employee 服务文件而非 index：避免 auth.index ↔ employee.index 的门面循环依赖
import { getAuthState } from "../employee/employee.service.js";

export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!token) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
  }

  const claims = verifyAccessToken(token);
  if (!claims) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "登录凭证无效或已过期", 401);
  }

  // 请求时查表：以数据库当前状态为准（停用/注销/改密后旧令牌立即失效）
  const state = await getAuthState(claims.sub);
  if (!state || state.status !== "ACTIVE" || state.tokenVersion !== claims.ver) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "登录凭证已失效，请重新登录", 401);
  }

  const ctx = getContext();
  ctx.userId = state.authUser.id;
  ctx.identityType = "employee";
  ctx.storeId = state.authUser.storeId ?? undefined;
  ctx.roles = state.authUser.roles;
  next();
}

export function requireRoles(...allowed: RoleCode[]) {
  return (_req: Request, _res: Response, next: NextFunction): void => {
    const roles = getContext().roles ?? [];
    if (!roles.some((r) => allowed.includes(r))) {
      throw new BusinessError(ERROR_CODES.FORBIDDEN, "无权限执行此操作", 403);
    }
    next();
  };
}
