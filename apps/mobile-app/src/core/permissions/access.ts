import {
  PERMISSIONS,
  POS_ACCESS,
  POS_ACCESS_PERMISSION,
  ROLE_LABELS,
  ROLE_CODES,
  STORE_MANAGEMENT_ROLES,
  isHqRole,
  type AuthUser,
  type PermissionCode,
  type PosAccessKey,
  type RoleCode,
} from "@restaurant/shared";

/**
 * 端侧权限判定（唯一入口）。
 *
 * 铁律：这里是**交互层**判定，只决定「显示/隐藏、能否进入」，不承担安全职责。
 * 真正的准入在后端：路由级 requirePermission + service 级 resolveStoreScope。
 * 因此本文件不做任何"角色 → 权限"的本地推演，只用服务端下发的 permissions；
 * 仅当令牌来自尚未下发 permissions 的旧后端时，才回退到 shared 里的同一份矩阵常量
 * （POS_ACCESS 与后端 requirePermission 的 seed 同源，不会各写一套）。
 */

export function hasPermission(user: AuthUser | null, code: PermissionCode): boolean {
  if (!user) return false;
  return user.permissions?.includes(code) ?? false;
}

export function hasAnyRole(user: AuthUser | null, roles: readonly RoleCode[]): boolean {
  if (!user) return false;
  return user.roles.some((role) => roles.includes(role as RoleCode));
}

/** 收银台能力（开台点单 / 收款结账 / 经营概况），与 desktop-cashier 同一口径 */
export function canUsePos(user: AuthUser | null, key: PosAccessKey): boolean {
  if (!user) return false;
  if (user.permissions && user.permissions.length > 0) {
    return hasPermission(user, POS_ACCESS_PERMISSION[key]);
  }
  return hasAnyRole(user, POS_ACCESS[key]);
}

/**
 * 排班管理（店长 / 厨师长；副厨师长经角色继承获得）。
 * 优先用服务端下发的 permissions（schedule:manage）；旧令牌未带 permissions 时回退到同一份角色口径。
 */
export function canManageSchedule(user: AuthUser | null): boolean {
  if (!user) return false;
  if (user.permissions && user.permissions.length > 0) {
    return hasPermission(user, PERMISSIONS.SCHEDULE_MANAGE);
  }
  return hasAnyRole(user, [
    ROLE_CODES.STORE_MANAGER,
    ROLE_CODES.HEAD_CHEF,
    ROLE_CODES.DEPUTY_HEAD_CHEF,
  ]);
}

/**
 * 经营数据（销售报表）。
 * 后端是 report:sales:read（财务 / 超管 / 门店管理层）；旧令牌没下发 permissions 时
 * 回退到「门店管理层或总部职能」这条同一口径的角色线，不放宽也不收紧。
 */
export function canViewSalesReport(user: AuthUser | null): boolean {
  if (!user) return false;
  if (user.permissions && user.permissions.length > 0) {
    return hasPermission(user, PERMISSIONS.REPORT_SALES_READ);
  }
  return isStoreManagement(user) || isHeadquarters(user);
}

/** 门店管理层（店长/经理/厨师长/副厨师长）：可见经营入口 */
export function isStoreManagement(user: AuthUser | null): boolean {
  return hasAnyRole(user, STORE_MANAGEMENT_ROLES);
}

/**
 * 总部职能线（总部角色域，见 shared ROLE_DEFINITIONS）：跨店视角，走独立的总部视图。
 * 只认角色域，不列角色码——未来新增总部职能角色自动命中，App 不需要再改。
 */
export function isHeadquarters(user: AuthUser | null): boolean {
  if (!user) return false;
  return user.roles.some((role) => isHqRole(role));
}

/**
 * 公告发布（含撤回）：总部职能域（默认自动授予）或店长。
 * 优先用服务端下发的 permissions（announcement:publish）；旧令牌未带 permissions 时回退到同一口径：
 * 总部域 || 店长（与后端 RBAC 种子 [...HQ_ROLE_CODES, STORE_MANAGER] 同源）。
 */
export function canPublishAnnouncement(user: AuthUser | null): boolean {
  if (!user) return false;
  if (user.permissions && user.permissions.length > 0) {
    return hasPermission(user, PERMISSIONS.ANNOUNCEMENT_PUBLISH);
  }
  return isHeadquarters(user) || hasAnyRole(user, [ROLE_CODES.STORE_MANAGER]);
}

export function roleLabels(user: AuthUser | null): string[] {
  if (!user) return [];
  return user.roles.map((role) => ROLE_LABELS[role as RoleCode] ?? role);
}

/** 是否处于「必须先改密」的强制态：此时除改密与登出外一律拦截 */
export function mustChangePassword(user: AuthUser | null): boolean {
  return user?.mustChangePassword === true;
}
