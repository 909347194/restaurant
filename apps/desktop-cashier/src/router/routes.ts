/**
 * 静态路由表（单一事实源）：侧边导航由本表过滤派生。
 * 权限门槛统一引用 shared 的 POS_ACCESS_PERMISSION（与后端 requirePermission 同源）；
 * 保留 meta.roles 仅用于无对应权限码的纯职能线可见性，不在这里写角色数组。
 */
import type { RouteRecordRaw } from "vue-router";
import { POS_ACCESS_PERMISSION } from "@restaurant/shared";

/** 收银台主布局下的业务路由（同时也是侧边导航来源） */
export const posChildrenRoutes: RouteRecordRaw[] = [
  {
    path: "dashboard",
    name: "dashboard",
    component: () => import("@/modules/dashboard/views/DashboardView.vue"),
    meta: { title: "经营概况", permissions: POS_ACCESS_PERMISSION.dashboard },
  },
  {
    path: "tables",
    name: "tables",
    component: () => import("@/modules/session/views/TableMapView.vue"),
    meta: { title: "桌台" },
  },
  {
    // 外带/快单：不挂桌台的 TAKEOUT 单（建单/待收款/收款/已收款待取上菜标记）
    path: "takeout",
    name: "takeout",
    component: () => import("@/modules/order/views/TakeoutView.vue"),
    meta: { title: "外带" },
  },
  {
    // 订单检索与补打：本店订单（默认今日，可切近 7 天），含已清台桌的订单；详情看明细/支付/售后，可补打结账单/后厨单
    path: "orders",
    name: "orders",
    component: () => import("@/modules/order/views/OrderHistoryView.vue"),
    meta: { title: "订单" },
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
    meta: { title: "收款", hidden: true, permissions: POS_ACCESS_PERMISSION.cashier },
  },
  {
    path: "shift",
    name: "shift",
    component: () => import("@/modules/shift/views/ShiftView.vue"),
    meta: { title: "交班", permissions: POS_ACCESS_PERMISSION.cashier },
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
    // 后厨第二屏：独立窗口，不登录、不进 PosLayout；身份由主进程设备身份注入
    path: "/kds",
    name: "kds",
    component: () => import("@/modules/kds/views/KdsView.vue"),
    meta: { title: "后厨大屏", requiresAuth: false },
  },
  {
    // 店长工作台：独立窗口，不进 PosLayout；身份由 auth:bootstrap 短期凭证注入，
    // 门店/角色/权限门禁在渲染层自检 + 后端 dish service 数据范围强校验，双重保障
    path: "/manager-workbench",
    name: "manager-workbench",
    component: () => import("@/modules/store/views/ManagerWorkbenchView.vue"),
    meta: { title: "店长工作台", requiresAuth: false },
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
