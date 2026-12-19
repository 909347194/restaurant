import type { RoleCode } from "@restaurant/shared";

/** 路由 meta 约定：roles 引用 shared 的 POS_ACCESS，不在这里写角色数组 */
declare module "vue-router" {
  interface RouteMeta {
    title?: string;
    roles?: readonly RoleCode[];
    hidden?: boolean;
    requiresAuth?: boolean;
  }
}

export {};
