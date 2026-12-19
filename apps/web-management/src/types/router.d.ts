import type { RoleCode } from '@restaurant/shared'

/** 路由 meta 约定（《客户端工程规范》§7）：菜单由路由表按 roles 过滤派生 */
declare module 'vue-router' {
  interface RouteMeta {
    /** 菜单/页签标题 */
    title?: string
    /** 可见角色（不填 = 任何已登录角色可见） */
    roles?: readonly RoleCode[]
    /** 不在侧边菜单显示（如 403、详情页） */
    hidden?: boolean
    /** 页面级缓存开关（配合 <KeepAlive>） */
    keepAlive?: boolean
    /** 侧边菜单所属功能域（工作台/人员管理/资源管理/资金管理/数据分析） */
    group?: string
    /** 是否需要登录，默认 true；仅登录页等显式写 false */
    requiresAuth?: boolean
  }
}

export {}
