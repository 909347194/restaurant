/**
 * 路由 / 菜单 / 快捷入口共用的准入判定（纯函数，无 Vue 依赖，可直接单测）。
 *
 * 语义（与后端 requirePermission 对齐）：
 * - 路由声明了 `meta.permissions`（功能权限码，支持多码任一）→ **只看权限码**；
 *   `meta.roles` 此时不参与判定——它只是默认角色矩阵的静态快照，无法表达「账号级权限例外」
 *   （角色基线 ∪ 额外授予 − 收回）：被例外授予某权限的员工后端放行（200），
 *   前端若再按 roles 卡一次就会 403，与真实权限自相矛盾；
 * - 路由没有 `meta.permissions` → 退回 `meta.roles`（PAGE_VISIBILITY：纯前端可见性，后端无静态权限码）。
 *
 * - 可选 `meta.roleDomain`（角色域附加门槛）：在 permissions 判定通过后，再要求「至少一个角色属于该角色域」。
 *   用于「权限码已下放给门店，但该页面只属于总部职能域」的场景（如公告管理：announcement:publish 已授予
 *   店长 + 总部职能域，店长发公告走 App，web 公告管理仅总部职能域可见 = 权限码 ∧ HQ 域）。
 *
 * 守卫、侧边菜单、工作台快捷入口必须全部经本函数，避免三处各判一套。
 */
import {
  HQ_ROLE_CODES,
  ROLE_DOMAINS,
  STORE_ROLE_CODES,
  type PermissionCode,
  type RoleCode,
  type RoleDomain,
} from "@restaurant/shared";

/** 角色域 → 该域全部角色码（由 shared 角色域事实源派生，新增总部职能角色自动生效） */
const ROLE_CODES_BY_DOMAIN: Record<RoleDomain, readonly RoleCode[]> = {
  [ROLE_DOMAINS.HQ]: HQ_ROLE_CODES,
  [ROLE_DOMAINS.STORE]: STORE_ROLE_CODES,
};

/** 路由 meta 中与准入相关的字段（RouteMeta 的结构子集） */
export interface RouteAccessMeta {
  /** 功能权限码：单个或多个（任一命中即放行） */
  permissions?: PermissionCode | readonly PermissionCode[];
  /** 可见角色：仅在没有 permissions 时作为兜底 */
  roles?: readonly RoleCode[];
  /** 角色域附加门槛（与 permissions 同时生效，AND 关系）：至少一个角色属于该角色域 */
  roleDomain?: RoleDomain;
}

/** 当前登录人的权限判定能力（auth store 的方法直接满足该形状） */
export interface AccessIdentity {
  hasPermission: (permission?: PermissionCode | readonly PermissionCode[]) => boolean;
  hasAnyRole: (roles?: readonly RoleCode[]) => boolean;
}

/**
 * 权限码判定（纯函数）：required 为空 → 通过；多个权限码 → 任一命中即通过；
 * 与后端 `requirePermission(a, b)` 的「任一命中」语义一致。
 */
export function hasAnyPermission(
  owned: readonly string[] | null | undefined,
  required?: PermissionCode | readonly PermissionCode[] | null,
): boolean {
  if (!required) return true;
  const needed = Array.isArray(required) ? required : [required];
  if (needed.length === 0) return true;
  const set = new Set(owned ?? []);
  return needed.some((code) => set.has(code));
}

/** 角色可见性判定（纯函数）：roles 为空 → 通过；否则任一命中 */
export function hasAnyRole(
  owned: readonly string[] | null | undefined,
  allowed?: readonly RoleCode[] | null,
): boolean {
  if (!allowed || allowed.length === 0) return true;
  const set = new Set(owned ?? []);
  return allowed.some((role) => set.has(role));
}

/** 某路由对当前身份是否放行（守卫、菜单、快捷入口的唯一判定入口） */
export function canAccessRoute(
  meta: RouteAccessMeta | null | undefined,
  identity: AccessIdentity,
): boolean {
  if (!meta) return true;
  const base = meta.permissions
    ? identity.hasPermission(meta.permissions)
    : meta.roles
      ? identity.hasAnyRole(meta.roles)
      : true;
  if (!base) return false;
  // 角色域附加门槛：与权限码 AND（不是兜底）——权限码来自账号级授权，角色域来自角色事实源
  if (meta.roleDomain) return identity.hasAnyRole(ROLE_CODES_BY_DOMAIN[meta.roleDomain]);
  return true;
}
