import { z } from "zod";
import { ORG_UNIT_TYPES } from "../constants/org.js";
import { ALL_ROLE_CODES, type RoleCode } from "../constants/roles.js";

const roleEnum = z.enum(ALL_ROLE_CODES as unknown as [RoleCode, ...RoleCode[]]);

/** 权限配置：角色直接授权与继承边（运行时有效权限集由后端按此计算并缓存） */
export const rbacConfigSchema = z.object({
  /** 角色 → 直接授权的权限码集合 */
  direct: z.record(roleEnum, z.array(z.string())),
  /** 角色 → 继承的父角色列表 */
  inherits: z.record(roleEnum, z.array(roleEnum)),
  /** 当前全局版本号（配置变更递增，缓存逻辑失效） */
  version: z.string(),
});
export type RbacConfig = z.infer<typeof rbacConfigSchema>;

/** 角色直接授权的权限码集合（一次覆盖式保存某角色的直接权限） */
export const setRolePermissionsSchema = z.object({
  permissions: z.array(z.string().min(1).max(64)).max(200),
});
export type SetRolePermissionsInput = z.infer<typeof setRolePermissionsSchema>;

/** 继承边：某角色继承哪些父角色（一次覆盖式保存该角色的父角色列表） */
export const setRoleInheritsSchema = z.object({
  parents: z.array(roleEnum).max(20),
});
export type SetRoleInheritsInput = z.infer<typeof setRoleInheritsSchema>;

/** 恢复默认配置的响应 */
export const rbacResetResultSchema = z.object({
  permissions: z.number().int(),
  inherits: z.number().int(),
});
export type RbacResetResult = z.infer<typeof rbacResetResultSchema>;

/**
 * 可见门店预览查询：按「角色 + 归属挂点」预览该角色能看到哪些店。
 * 后端用与真实鉴权同一个 computeStoreScope 计算，避免预览与实际行为漂移。
 */
export const scopePreviewQuerySchema = z.object({
  role: roleEnum,
  /** 老归属：挂具体门店（优先） */
  storeId: z.string().min(1).optional(),
  /** 新归属：挂组织节点（业态/区域/门店） */
  orgUnitId: z.string().uuid().optional(),
  /** 财务专属：显式门店白名单（逗号分隔）；非空时预览只列这几家店 */
  scopeStoreIds: z.string().optional(),
});
export type ScopePreviewQuery = z.infer<typeof scopePreviewQuerySchema>;

/** 预览结果：anchor 为 null 表示全局角色不按挂点限制（超管/财务全店）。 */
export const scopePreviewSchema = z.object({
  role: roleEnum,
  anchor: z
    .object({
      orgUnitId: z.string(),
      type: z.enum(ORG_UNIT_TYPES),
      name: z.string(),
    })
    .nullable(),
  stores: z.array(z.object({ id: z.string(), name: z.string() })),
  crossStore: z.boolean(),
  dataScopeWritable: z.boolean(),
});
export type ScopePreview = z.infer<typeof scopePreviewSchema>;
