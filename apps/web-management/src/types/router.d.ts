import type { PermissionCode, RoleCode, RoleDomain } from "@restaurant/shared";

/** 路由 meta 约定（《客户端工程规范》§7）：菜单由路由表按 roles/permissions 过滤派生 */
declare module "vue-router" {
  interface RouteMeta {
    /** 菜单/页签标题 */
    title?: string;
    /** 可见角色（纯前端可见性门槛 PAGE_VISIBILITY；不填 = 任何已登录角色可见） */
    roles?: readonly RoleCode[];
    /**
     * 功能权限码（后端有静态门槛的菜单，与 requirePermission 同源）。
     * 单个或多个（任一命中）；声明后**只看权限码**，roles 不再参与判定（见 router/access.ts）。
     */
    permissions?: PermissionCode | readonly PermissionCode[];
    /**
     * 角色域附加门槛（与 permissions 同时生效，AND）：至少一个角色属于该域（HQ / STORE）。
     * 用于「权限码已下放门店、但该页面只属于总部职能域」的入口（公告管理 = announcement:publish ∧ HQ 域）。
     */
    roleDomain?: RoleDomain;
    /** 不在侧边菜单显示（如 403、详情页） */
    hidden?: boolean;
    /**
     * 单店型页面（门店菜品/桌台/交班）：必须落到具体一家店。
     * 顶栏「当前门店」选择器据此不提供「全部门店」选项；上下文为全部门店时页面自动落到范围内第一家。
     */
    requireStore?: boolean;
    /** 页面级缓存开关（配合 <KeepAlive>） */
    keepAlive?: boolean;
    /** 侧边菜单所属功能域（工作台/人员管理/资源管理/资金管理/数据分析） */
    group?: string;
    /** 是否需要登录，默认 true；仅登录页等显式写 false */
    requiresAuth?: boolean;
  }
}

export {};
