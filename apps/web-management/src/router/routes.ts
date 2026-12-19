/**
 * 静态路由表（单一事实源）：侧边菜单由本表过滤派生，不另维护菜单配置。
 * meta 字段约定见 src/types/router.d.ts。
 */
import type { RouteRecordRaw } from 'vue-router'
import { ROLE_CODES, STORE_MANAGEMENT_ROLES, PAGE_ACCESS } from '@restaurant/shared'

/** 管理后台主布局下的业务路由（同时也是菜单来源） */
export const adminChildrenRoutes: RouteRecordRaw[] = [
  {
    path: 'dashboard',
    name: 'dashboard',
    component: () => import('@/modules/dashboard/views/DashboardView.vue'),
    meta: { title: '经营概览', group: '工作台' },
  },
  {
    path: 'change-password',
    name: 'change-password',
    component: () => import('@/modules/auth/views/ChangePasswordView.vue'),
    meta: { title: '修改密码', hidden: true },
  },
  {
    path: 'employees',
    name: 'employees',
    component: () => import('@/modules/employee/views/EmployeeListView.vue'),
    meta: { title: '员工管理', group: '人员管理', roles: [...PAGE_ACCESS.employees] },
  },
  {
    path: 'store/org',
    name: 'store-org',
    component: () => import('@/modules/store/views/StoreOrgView.vue'),
    meta: { title: '组织与门店', group: '资源管理', roles: [ROLE_CODES.SUPER_ADMIN] },
  },
  {
    path: 'store/categories',
    name: 'store-categories',
    component: () => import('@/modules/store/views/CategoryView.vue'),
    meta: { title: '商品分类', group: '资源管理', roles: [ROLE_CODES.SUPER_ADMIN] },
  },
  {
    path: 'store/goods',
    name: 'store-goods',
    component: () => import('@/modules/store/views/GoodsLibraryView.vue'),
    meta: { title: '品牌商品库', group: '资源管理', roles: [ROLE_CODES.SUPER_ADMIN] },
  },
  {
    path: 'store/menu',
    name: 'store-menu',
    component: () => import('@/modules/store/views/StoreMenuView.vue'),
    meta: {
      title: '门店菜品',
      group: '资源管理',
      roles: [ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES],
    },
  },
  {
    path: 'orders',
    name: 'orders',
    component: () => import('@/modules/order/views/OrderView.vue'),
    meta: {
      title: '订单管理',
      group: '资金管理',
      roles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.FINANCE, ...STORE_MANAGEMENT_ROLES],
    },
  },
  {
    path: 'finance/payroll',
    name: 'finance-payroll',
    component: () => import('@/modules/finance/views/PayrollView.vue'),
    meta: { title: '薪资核算', group: '资金管理', roles: [...PAGE_ACCESS.financePayroll] },
  },
  {
    path: 'finance/adjustments',
    name: 'finance-adjustments',
    component: () => import('@/modules/finance/views/AdjustmentView.vue'),
    meta: { title: '售后调整', group: '资金管理', roles: [...PAGE_ACCESS.orderAdjustments] },
  },
  {
    path: 'reports/sales',
    name: 'report-sales',
    component: () => import('@/modules/report/views/ReportView.vue'),
    meta: {
      title: '销售报表',
      group: '数据分析',
      roles: [...PAGE_ACCESS.reportSales],
    },
  },
  {
    path: 'reports/funds-daily',
    name: 'funds-daily',
    component: () => import('@/modules/report/views/FundsDailyView.vue'),
    meta: {
      title: '资金日报',
      group: '数据分析',
      roles: [...PAGE_ACCESS.fundsDaily],
    },
  },
  {
    path: 'reports/cost',
    name: 'report-cost',
    component: () => import('@/modules/report/views/CostView.vue'),
    meta: { title: '成本分析', group: '数据分析', roles: [ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] },
  },
]

export const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: () => import('@/modules/auth/views/LoginView.vue'),
    meta: { title: '登录', requiresAuth: false, hidden: true },
  },
  {
    path: '/',
    component: () => import('@/layouts/AdminLayout.vue'),
    meta: { requiresAuth: true },
    children: [
      { path: '', redirect: { name: 'dashboard' } },
      ...adminChildrenRoutes,
      {
        path: '403',
        name: 'forbidden',
        component: () => import('@/modules/auth/views/ForbiddenView.vue'),
        meta: { title: '无权限', hidden: true },
      },
    ],
  },
  {
    // 后厨大屏 KDS：独立布局路由区，不显示后台菜单，共用请求层与 Socket.IO 封装
    path: '/kds',
    component: () => import('@/layouts/KdsLayout.vue'),
    meta: {
      title: '后厨大屏',
      requiresAuth: true,
      roles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.STORE_MANAGER, ROLE_CODES.HEAD_CHEF, ROLE_CODES.DEPUTY_HEAD_CHEF],
    },
    children: [
      {
        path: '',
        name: 'kds',
        component: () => import('@/modules/kds/views/KdsView.vue'),
        meta: { title: '后厨大屏', hidden: true },
      },
    ],
  },
  { path: '/:pathMatch(.*)*', redirect: { name: 'dashboard' } },
]
