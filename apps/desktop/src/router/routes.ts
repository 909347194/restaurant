/**
 * 静态路由表（单一事实源）：侧边导航由本表过滤派生。
 * 角色门槛统一引用 shared 的 POS_ACCESS（D6：不新增角色，按门店职能线划分）。
 */
import type { RouteRecordRaw } from "vue-router";
import { POS_ACCESS } from "@restaurant/shared";

/** 收银台主布局下的业务路由（同时也是侧边导航来源） */
export const posChildrenRoutes: RouteRecordRaw[] = [
  {
    path: "dashboard",
    name: "dashboard",
    component: () => import("@/modules/dashboard/views/DashboardView.vue"),
    meta: { title: "经营概况", roles: [...POS_ACCESS.dashboard] },
  },
  {
    path: "tables",
    name: "tables",
    component: () => import("@/modules/session/views/TableMapView.vue"),
    meta: { title: "桌台" },
  },
  {
    path: "sessions/:id/order",
    name: "session-order",
    component: () => import("@/modules/order/views/OrderView.vue"),
    meta: { title: "点单", hidden: true },
  },
  {
    path: "sessions/:id/checkout",
    name: "session-checkout",
    component: () => import("@/modules/checkout/views/CheckoutView.vue"),
    meta: { title: "收款", hidden: true, roles: [...POS_ACCESS.cashier] },
  },
  {
    path: "shift",
    name: "shift",
    component: () => import("@/modules/shift/views/ShiftView.vue"),
    meta: { title: "交班", roles: [...POS_ACCESS.cashier] },
  },
  {
    path: "settings",
    name: "settings",
    component: () => import("@/modules/settings/views/SettingsView.vue"),
    meta: { title: "设置" },
  },
  {
    path: "change-password",
    name: "change-password",
    component: () => import("@/modules/auth/views/ChangePasswordView.vue"),
    meta: { title: "修改密码", hidden: true },
  },
  {
    path: "403",
    name: "forbidden",
    component: () => import("@/modules/auth/views/ForbiddenView.vue"),
    meta: { title: "无权限", hidden: true },
  },
];

export const routes: RouteRecordRaw[] = [
  {
    path: "/login",
    name: "login",
    component: () => import("@/modules/auth/views/LoginView.vue"),
    meta: { title: "登录", requiresAuth: false },
  },
  {
    path: "/",
    component: () => import("@/layouts/PosLayout.vue"),
    meta: { requiresAuth: true },
    children: [
      {
        path: "",
        name: "home",
        component: () => import("@/layouts/HomeRedirect.vue"),
        meta: { title: "首页", hidden: true },
      },
      ...posChildrenRoutes,
    ],
  },
  { path: "/:pathMatch(.*)*", redirect: { name: "home" } },
];
