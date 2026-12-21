/**
 * 鉴权中间件：
 * - authenticate：解析 Bearer access token → 校验签名/有效期 → 查员工当前状态与 tokenVersion
 *   → 写入 ALS 上下文（userId / identityType / storeId / orgUnitId / scopeStoreIds / roles / permissions）；
 * - requirePermission：按权限码放行（功能权限，route 层声明），查 ctx.permissions 的 O(1) Set。
 *
 * 职责边界：本层只判"能不能做"（功能权限）；"能看哪家店的数据"（数据范围）
 * 由 service 层的 store.scope 统一兜底，两者不互相代替。
 */
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, type PermissionCode } from "@restaurant/shared";
import { verifyAccessToken } from "../../core/auth/jwt.js";
import { assertStoreMenuWriteSource } from "../../core/auth/token-source.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { loadPermissions } from "../rbac/rbac.service.js";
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
  ctx.orgUnitId = state.authUser.orgUnitId ?? undefined;
  ctx.scopeStoreIds = state.authUser.scopeStoreIds ?? undefined;
  ctx.roles = state.authUser.roles;
  ctx.mustChangePassword = state.authUser.mustChangePassword;
  // 来源标记（仅桌面端会话家族签发的令牌带 src；web 令牌为 undefined）
  ctx.tokenSource = claims.src;
  // 功能权限：角色有效集（缓存）+ 账号级例外（随员工行现算）→ O(1) Set 命中
  ctx.permissions = await loadPermissions(state.authUser.roles, state.permissionOverrides);
  next();
}

/**
 * 强制改密硬拦：未改密账户只允许调用鉴权自身接口（改密 / 登出 / me / 刷新），
 * 业务接口一律 403，杜绝绕过前端守卫直接打 API。
 * 用法：挂在业务路由 authenticate 之后；auth 路由不挂（否则改密自身被拦成死锁）。
 */
export function requirePasswordChanged(_req: Request, _res: Response, next: NextFunction): void {
  if (getContext().mustChangePassword) {
    throw new BusinessError(ERROR_CODES.PASSWORD_CHANGE_REQUIRED, "请先修改初始密码后再操作", 403);
  }
  next();
}

/**
 * 功能权限准入（route 层集中声明）：只做 ctx.permissions.has()，不查库、不递归。
 * 多参数默认任一命中即放行（对齐原 requireRoles 的 some 语义）。
 */
export function requirePermission(...permissions: PermissionCode[]) {
  return (_req: Request, _res: Response, next: NextFunction): void => {
    const owned = getContext().permissions;
    if (!owned || !permissions.some((p) => owned.has(p))) {
      throw new BusinessError(ERROR_CODES.FORBIDDEN, "无权限执行此操作", 403);
    }
    next();
  };
}

/**
 * 门店菜品写入口硬拦（requirePermission 的来源变体）：
 * 权限码任一命中 ∧（超管角色 ∨ 桌面端设备凭证 src=desktop-workbench）。
 * 用于门店菜品上架 / 门店经营档案写；改价/上下架/沽清在 store.service 内按字段做同样的来源断言。
 */
export function requireStoreMenuWrite(...permissions: PermissionCode[]) {
  return (_req: Request, _res: Response, next: NextFunction): void => {
    const owned = getContext().permissions;
    if (!owned || !permissions.some((p) => owned.has(p))) {
      throw new BusinessError(ERROR_CODES.FORBIDDEN, "无权限执行此操作", 403);
    }
    assertStoreMenuWriteSource();
    next();
  };
}
