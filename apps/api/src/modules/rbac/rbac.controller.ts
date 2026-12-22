/** rbac controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { ALL_ROLE_CODES, ERROR_CODES, type RoleCode } from "@restaurant/shared";
import { BusinessError } from "../../core/errors/business.error.js";
import { success } from "../../core/response/index.js";
import {
  rbacConfigSchema,
  rolePermissionsQuerySchema,
  rolePermissionsResultSchema,
  scopePreviewQuerySchema,
  setRoleInheritsSchema,
  setRolePermissionsSchema,
} from "./rbac.schema.js";
import {
  getRbacConfig,
  listPermissionExceptions,
  previewScope,
  resetRbacConfig,
  rolePermissionsForRoles,
  setRoleInherits,
  setRolePermissions,
} from "./rbac.service.js";

/** 路径参数 role 合法性校验：只接受 7 个角色码。 */
function parseRole(raw: string): RoleCode {
  if (!(ALL_ROLE_CODES as readonly string[]).includes(raw)) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `未知角色：${raw}`, 400);
  }
  return raw as RoleCode;
}

/** 当前运行时权限配置（两表原样 + 版本号）。 */
export async function getRbacConfigHandler(_req: Request, res: Response): Promise<void> {
  const cfg = await getRbacConfig();
  success(res, rbacConfigSchema.parse(cfg));
}

/** 保存某角色的直接授权：权限码由 service 校验并过滤。 */
export async function setRolePermissionsHandler(req: Request, res: Response): Promise<void> {
  const role = parseRole(String(req.params.role));
  const { permissions } = setRolePermissionsSchema.parse(req.body);
  success(res, await setRolePermissions(role, permissions));
}

/** 保存某角色的继承父角色。 */
export async function setRoleInheritsHandler(req: Request, res: Response): Promise<void> {
  const role = parseRole(String(req.params.role));
  const { parents } = setRoleInheritsSchema.parse(req.body);
  success(res, await setRoleInherits(role, parents));
}

/** 恢复默认配置（shared 矩阵反推值）。 */
export async function resetRbacConfigHandler(_req: Request, res: Response): Promise<void> {
  success(res, await resetRbacConfig());
}

/** 可见门店预览：按角色 + 归属挂点计算数据范围（仅超管配置页使用） */
export async function previewScopeHandler(req: Request, res: Response): Promise<void> {
  const query = scopePreviewQuerySchema.parse(req.query);
  success(res, await previewScope(query));
}

/** 角色基线并集：建号时按所选角色实时预览「仅按角色能做什么」（不落库、不含账号例外） */
export async function rolePermissionsHandler(req: Request, res: Response): Promise<void> {
  const { roles } = rolePermissionsQuerySchema.parse(req.body);
  const permissions = await rolePermissionsForRoles(roles);
  success(res, rolePermissionsResultSchema.parse({ roles, permissions }));
}

/** 账号级权限例外总览：哪些账号偏离了角色基线、偏离在哪些码上 */
export async function listPermissionExceptionsHandler(_req: Request, res: Response): Promise<void> {
  success(res, await listPermissionExceptions());
}
