/**
 * 静态路由表（单一事实源）：侧边菜单由本表过滤派生，不另维护菜单配置。
 * meta 字段约定见 src/types/router.d.ts（requireStore 标记「必须落到具体一家店」的页面）。
 * 页面角色门槛统一引用 shared 的 PAGE_ACCESS / PAGE_VISIBILITY，不在这里写角色数组。
 */
import type { RouteRecordRaw } from "vue-router";
import {
  PERMISSIONS,
  PAGE_ACCESS,
  PAGE_ACCESS_PERMISSION,
  PAGE_VISIBILITY,
  POS_ACCESS,
  POS_ACCESS_PERMISSION,
  ROLE_DOMAINS,
} from "@restaurant/shared";

/** 管理后台主布局下的业务路由（同时也是菜单来源） */
export const adminChildrenRoutes: RouteRecordRaw[] = [
  {
    path: "dashboard",
    name: "dashboard",
    component: () => import("@/modules/dashboard/views/DashboardView.vue"),
    meta: { title: "经营概览", group: "工作台" },
  },
  {
    // 我的档案：不设 roles/permissions——任何已登录、已改密员工可见（接口侧零参数只返回本人）
    path: "profile",
    name: "my-profile",
    component: () => import("@/modules/employee/views/MyProfileView.vue"),
    meta: { title: "我的档案", group: "个人中心" },
  },
  {
    path: "employees",
    name: "employees",
    component: () => import("@/modules/employee/views/EmployeeListView.vue"),
    meta: {
      title: "员工管理",
      group: "组织与人员",
      roles: [...PAGE_ACCESS.employees],
      permissions: PAGE_ACCESS_PERMISSION.employees,
    },
  },
  {
    // 考勤查询（管理端只读，2026-12-22）：考勤由门店管理；管理端按职能负责，当前总部尚无考勤职能角色（未来「总部-人事」）。
    // 准入 = attendance:read ∧ 总部职能域（roleDomain: HQ，与公告管理同写法）：
    // - 不写 meta.roles / 不进 PAGE_VISIBILITY——没有「默认角色快照」，纯粹按考勤职能授予的权限码进门；
    // - 门店管理层虽持 attendance:read（App 工作台「考勤管理」用），但属门店域，不进管理端这页；
    // - 当前现有总部角色（超管 / 财务）不持 attendance:read，所以页面暂无人可见；未来考勤职能落地并授予该码后自动出现。
    // 本页只有看板与工时汇总，没有任何补卡 / 复核入口（写 attendance:manage 只归门店）；范围由后端 resolveStoreScope 收口。
    path: "attendance/records",
    name: "attendance-records",
    component: () => import("@/modules/attendance/views/AttendanceQueryView.vue"),
    meta: {
      title: "考勤查询",
      group: "组织与人员",
      permissions: PERMISSIONS.ATTENDANCE_READ,
      roleDomain: ROLE_DOMAINS.HQ,
      requireStore: true,
    },
  },
  {
    // 公告管理（总部职能域专用）：announcement:publish 已授予店长 + 总部职能域，
    // 但 web 公告页只对总部职能域开放（方案 A：店长在 web 保持「轻」，发公告走 App 工作台，范围锁本店）。
    // 判定 = 权限码 ∧ HQ 角色域，见 router/access.ts 的 roleDomain。
    path: "announcements",
    name: "announcements",
    component: () => import("@/modules/announcement/views/AnnouncementView.vue"),
    meta: {
      title: "公告管理",
      group: "公告与审计",
      permissions: PERMISSIONS.ANNOUNCEMENT_PUBLISH,
      roleDomain: ROLE_DOMAINS.HQ,
    },
  },
  {
    path: "permissions",
    name: "permission-matrix",
    component: () => import("@/modules/permission/views/PermissionMatrixView.vue"),
    meta: { title: "权限矩阵", group: "组织与人员", roles: [...PAGE_VISIBILITY.permissions] },
  },
  {
    path: "store/org",
    name: "store-org",
    component: () => import("@/modules/store/views/StoreOrgView.vue"),
    meta: { title: "组织与门店", group: "组织与人员", roles: [...PAGE_VISIBILITY.storeOrg] },
  },
  {
    path: "store/consumer-brand",
    name: "store-consumer-brand",
    component: () => import("@/modules/store/views/ConsumerBrandView.vue"),
    meta: { title: "门店风格与品牌", group: "门店运营", roles: [...PAGE_VISIBILITY.consumerBrand] },
  },
  {
    path: "store/categories",
    name: "store-categories",
    component: () => import("@/modules/store/views/CategoryView.vue"),
    meta: { title: "商品分类", group: "商品与库存", roles: [...PAGE_VISIBILITY.storeCategories] },
  },
  {
    path: "store/goods",
    name: "store-goods",
    component: () => import("@/modules/store/views/GoodsLibraryView.vue"),
    meta: { title: "品牌商品库", group: "商品与库存", roles: [...PAGE_VISIBILITY.storeGoods] },
  },
  {
    path: "store/menu",
    name: "store-menu",
    component: () => import("@/modules/store/views/StoreMenuView.vue"),
    meta: {
      title: "门店菜品",
      group: "门店运营",
      roles: [...PAGE_VISIBILITY.storeMenu],
      requireStore: true,
    },
  },
  {
    path: "store/tables",
    name: "store-tables",
    component: () => import("@/modules/store/views/TableManageView.vue"),
    meta: {
      title: "桌台管理",
      group: "门店运营",
      roles: [...PAGE_VISIBILITY.diningTables],
      requireStore: true,
    },
  },
  {
    path: "stock/inventories",
    name: "stock-inventories",
    component: () => import("@/modules/stock/views/InventoryView.vue"),
    meta: { title: "库存台账", group: "商品与库存", roles: [...PAGE_VISIBILITY.stockInventories] },
  },
  {
    path: "stock/purchases",
    name: "stock-purchases",
    component: () => import("@/modules/stock/views/PurchaseView.vue"),
    meta: {
      title: "采购入库",
      group: "商品与库存",
      roles: [...PAGE_ACCESS.stockPurchasesRead],
      permissions: PAGE_ACCESS_PERMISSION.stockPurchasesRead,
    },
  },
  {
    // 盘点核对（端分工）：盘点单在桌面工作台录入、本页核对（确认按差额调账 / 驳回）
    path: "stock/inventory-counts",
    name: "stock-inventory-counts",
    component: () => import("@/modules/stock/views/InventoryCountView.vue"),
    meta: {
      title: "盘点核对",
      group: "商品与库存",
      roles: [...PAGE_ACCESS.stockAdjust],
      permissions: PAGE_ACCESS_PERMISSION.stockAdjust,
    },
  },
  {
    path: "print/printers",
    name: "print-printers",
    component: () => import("@/modules/print/views/PrintersView.vue"),
    meta: {
      title: "打印设备",
      group: "门店运营",
      roles: [...PAGE_ACCESS.printManagement],
      permissions: PAGE_ACCESS_PERMISSION.printManagement,
    },
  },
  {
    path: "print/template",
    name: "print-template",
    component: () => import("@/modules/print/views/PrintTemplateView.vue"),
    meta: {
      title: "打印模板",
      group: "门店运营",
      roles: [...PAGE_ACCESS.printManagement],
      permissions: PAGE_ACCESS_PERMISSION.printManagement,
    },
  },
  {
    path: "print/routing",
    name: "print-routing",
    component: () => import("@/modules/print/views/PrintRoutingView.vue"),
    meta: {
      title: "分厨路由",
      group: "门店运营",
      roles: [...PAGE_ACCESS.printManagement],
      permissions: PAGE_ACCESS_PERMISSION.printManagement,
    },
  },
  {
    path: "print/tasks",
    name: "print-tasks",
    component: () => import("@/modules/print/views/PrintTasksView.vue"),
    meta: {
      title: "打印任务",
      group: "门店运营",
      roles: [...PAGE_ACCESS.printManagement],
      permissions: PAGE_ACCESS_PERMISSION.printManagement,
    },
  },
  {
    path: "orders",
    name: "orders",
    component: () => import("@/modules/order/views/OrderView.vue"),
    meta: {
      title: "订单管理",
      group: "门店运营",
      roles: [...PAGE_VISIBILITY.orders],
    },
  },
  {
    path: "finance/settlements",
    name: "finance-settlements",
    component: () => import("@/modules/settlement/views/SettlementsView.vue"),
    meta: {
      title: "日结单",
      group: "财务与薪资",
      roles: [...PAGE_ACCESS.dailySettlementRead],
      permissions: PAGE_ACCESS_PERMISSION.dailySettlementRead,
    },
  },
  {
    path: "finance/shifts",
    name: "finance-shifts",
    component: () => import("@/modules/cash-shift/views/ShiftRecordsView.vue"),
    // 交班记录只读：与后端 GET /cash-shifts 同源引用 POS_ACCESS.shiftRead（店长/经理/财务/超管）
    meta: {
      title: "交班记录",
      group: "财务与薪资",
      roles: [...POS_ACCESS.shiftRead],
      permissions: POS_ACCESS_PERMISSION.shiftRead,
      // 交班记录按单店查询：顶栏「当前门店」选择器不提供「全部门店」
      requireStore: true,
    },
  },
  {
    path: "finance/expenses",
    name: "finance-expenses",
    component: () => import("@/modules/finance/views/ExpenseView.vue"),
    meta: {
      title: "期间费用",
      group: "财务与薪资",
      roles: [...PAGE_VISIBILITY.expenses],
      permissions: PAGE_ACCESS_PERMISSION.expenses,
    },
  },
  {
    path: "finance/suppliers",
    name: "finance-suppliers",
    component: () => import("@/modules/finance/views/SupplierView.vue"),
    meta: {
      title: "供应商",
      group: "财务与薪资",
      roles: [...PAGE_VISIBILITY.suppliers],
      permissions: PAGE_ACCESS_PERMISSION.suppliers,
    },
  },
  {
    path: "finance/payables",
    name: "finance-payables",
    component: () => import("@/modules/finance/views/PayableView.vue"),
    meta: {
      title: "应付账款",
      group: "财务与薪资",
      roles: [...PAGE_VISIBILITY.payables],
      permissions: PAGE_ACCESS_PERMISSION.payables,
    },
  },
  {
    path: "finance/payroll",
    name: "finance-payroll",
    component: () => import("@/modules/finance/views/PayrollView.vue"),
    meta: {
      title: "薪资核算",
      group: "财务与薪资",
      roles: [...PAGE_ACCESS.financePayroll],
      permissions: PAGE_ACCESS_PERMISSION.financePayroll,
    },
  },
  {
    path: "finance/payroll-roster",
    name: "finance-payroll-roster",
    component: () => import("@/modules/finance/views/PayrollRosterView.vue"),
    // 发薪名册：与后端 GET /employees/payroll-roster 同源（payroll:read → 财务/超管）
    meta: {
      title: "发薪名册",
      group: "财务与薪资",
      roles: [...PAGE_ACCESS.financePayroll],
      permissions: PAGE_ACCESS_PERMISSION.financePayroll,
    },
  },
  {
    path: "finance/operation-logs",
    name: "finance-operation-logs",
    component: () => import("@/modules/operation-log/views/OperationLogView.vue"),
    meta: {
      title: "操作日志",
      group: "公告与审计",
      roles: [...PAGE_VISIBILITY.operationLogs],
    },
  },
  {
    path: "finance/adjustments",
    name: "finance-adjustments",
    component: () => import("@/modules/finance/views/AdjustmentView.vue"),
    meta: {
      title: "售后调整",
      group: "财务与薪资",
      roles: [...PAGE_ACCESS.orderAdjustments],
      permissions: PAGE_ACCESS_PERMISSION.orderAdjustments,
    },
  },
  {
    path: "reports/sales",
    name: "report-sales",
    component: () => import("@/modules/report/views/ReportView.vue"),
    meta: {
      title: "销售报表",
      group: "数据分析",
      roles: [...PAGE_ACCESS.reportSales],
      permissions: PAGE_ACCESS_PERMISSION.reportSales,
    },
  },
  {
    path: "reports/funds-daily",
    name: "funds-daily",
    component: () => import("@/modules/report/views/FundsDailyView.vue"),
    meta: {
      title: "资金日报",
      group: "数据分析",
      roles: [...PAGE_ACCESS.fundsDaily],
      permissions: PAGE_ACCESS_PERMISSION.fundsDaily,
    },
  },
  {
    path: "reports/cost",
    name: "report-cost",
    component: () => import("@/modules/report/views/CostView.vue"),
    meta: {
      title: "成本分析",
      group: "数据分析",
      roles: [...PAGE_VISIBILITY.reportCost],
      permissions: PAGE_ACCESS_PERMISSION.reportCost,
    },
  },
  {
    path: "reports/overview",
    name: "report-overview",
    component: () => import("@/modules/report/views/OverviewView.vue"),
    meta: {
      title: "经营总览",
      group: "数据分析",
      roles: [...PAGE_VISIBILITY.reportOverview],
      permissions: PAGE_ACCESS_PERMISSION.reportOverview,
    },
  },
];

export const routes: RouteRecordRaw[] = [
  {
    path: "/login",
    name: "login",
    component: () => import("@/modules/auth/views/LoginView.vue"),
    meta: { title: "登录", requiresAuth: false, hidden: true },
  },
  {
    // 修改密码：独立布局（不进 AdminLayout）。否则强制改密期间后台布局仍会挂载并预取
    // /store/stores 等接口，密码未改前的受限令牌会吃 403 并把错误缓存进门店查询，
    // 改密成功后顶栏拿不到门店列表（单店徽标 / 运营页门店下拉全空）。
    path: "/change-password",
    name: "change-password",
    component: () => import("@/modules/auth/views/ChangePasswordView.vue"),
    meta: { title: "修改密码", requiresAuth: true, hidden: true },
  },
  {
    path: "/",
    component: () => import("@/layouts/AdminLayout.vue"),
    meta: { requiresAuth: true },
    children: [
      { path: "", redirect: { name: "dashboard" } },
      ...adminChildrenRoutes,
      {
        path: "403",
        name: "forbidden",
        component: () => import("@/modules/auth/views/ForbiddenView.vue"),
        meta: { title: "无权限", hidden: true },
      },
    ],
  },
  {
    // App 内嵌后厨看板公共入口：一次性票换只读会话，无需管理端登录（不改 /kds 的登录态与权限）
    path: "/kds/entry",
    name: "kds-embed",
    component: () => import("@/modules/kds/views/KdsEmbedEntryView.vue"),
    meta: { title: "后厨看板", requiresAuth: false, hidden: true },
  },
  {
    // 后厨大屏 KDS：独立布局路由区，不显示后台菜单，共用请求层与 Socket.IO 封装
    path: "/kds",
    component: () => import("@/layouts/KdsLayout.vue"),
    meta: {
      title: "后厨大屏",
      requiresAuth: true,
      roles: [...PAGE_VISIBILITY.kds],
    },
    children: [
      {
        path: "",
        name: "kds",
        component: () => import("@/modules/kds/views/KdsView.vue"),
        meta: { title: "后厨大屏", hidden: true },
      },
    ],
  },
  { path: "/:pathMatch(.*)*", redirect: { name: "dashboard" } },
];
