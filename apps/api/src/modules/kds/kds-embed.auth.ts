/**
 * KDS 路由鉴权：同时接受员工 access token 与 App 内嵌看板只读令牌。
 *
 * - 先尝试 verifyKdsEmbedToken（typ=kds_embed，专用只读令牌）：命中则实时核对员工状态与
 *   tokenVersion，只注入 KDS_ACCESS 权限 + 锁定门店，不加载员工角色/不授予任何其他权限；
 * - 否则交回正常员工 authenticate（完整员工身份与权限表）。
 *
 * 其他业务路由仍只挂 authenticate，因此内嵌看板令牌无法访问 KDS 之外的任何接口。
 */
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PERMISSIONS } from "@restaurant/shared";
import { verifyKdsEmbedToken } from "../../core/auth/kds-embed-jwt.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { authenticate } from "../auth/auth.middleware.js";
import { getAuthState } from "../employee/employee.service.js";

export async function authenticateKdsOrEmbed(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const embed = token ? verifyKdsEmbedToken(token) : null;

  if (!embed) {
    await authenticate(req, res, next);
    return;
  }

  const state = await getAuthState(embed.sub);
  if (!state || state.status !== "ACTIVE" || state.tokenVersion !== embed.ver) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "后厨看板凭证已失效，请重新进入", 401);
  }

  const ctx = getContext();
  ctx.userId = state.authUser.id;
  ctx.identityType = "employee";
  // 锁定票据绑定的门店：resolveStoreScope 按该门店所属组织节点解析，service 再按 kdsEmbedStoreId 精确卡死
  ctx.storeId = embed.storeId;
  ctx.roles = [];
  ctx.permissions = new Set([PERMISSIONS.KDS_ACCESS]);
  ctx.mustChangePassword = false;
  ctx.kdsEmbedStoreId = embed.storeId;
  next();
}
