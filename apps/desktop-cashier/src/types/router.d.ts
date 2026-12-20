import type { PermissionCode, RoleCode } from "@restaurant/shared";

/**
 * 路由 meta 约定：
 * - permissions 引用 shared 的 POS_ACCESS_PERMISSION（功能权限码，与后端 requirePermission 同源，优先判定）；
 * - roles 引用 shared 的 POS_ACCESS（纯职能线可见性兜底，不在这里写角色数组）。
 */
declare module "vue-router" {
  interface RouteMeta {
    title?: string;
    roles?: readonly RoleCode[];
    permissions?: PermissionCode;
    hidden?: boolean;
    requiresAuth?: boolean;
  }
}

export {};
