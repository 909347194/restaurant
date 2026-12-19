/**
 * 页面级访问矩阵：前端菜单可见性与后端路由准入的**单一事实源**。
 *
 * 覆盖范围：有明确角色门槛、且前后端一一对应的页面/接口——
 * - 员工管理（后端整路由 requireRoles = SUPER_ADMIN）
 * - 薪资核算（后端整路由 requireRoles = FINANCE / SUPER_ADMIN）
 * - 销售报表（后端整路由 requireRoles = FINANCE / SUPER_ADMIN / 门店管理层）
 * - 售后调整（后端整路由 requireRoles = FINANCE / SUPER_ADMIN）
 * - 资金日报（后端该路由 requireRoles = FINANCE / SUPER_ADMIN / 门店管理层）
 *
 * 不纳入：store / order / kds 这类「登录即可访问、靠 resolveStoreScope 按数据范围过滤」的接口，
 * 它们的权限是动态的（取决于当前用户门店归属），不是静态角色门槛，由各自集成测试的越店用例覆盖。
 * 成本分析页为纯占位（不调接口），也不纳入。
 *
 * 前端 routes.ts 的 meta.roles 与后端各路由的 requireRoles 均引用本矩阵，
 * 新增职能角色时改一处即可，杜绝两端白名单漂移。
 */
import { ROLE_CODES, STORE_MANAGEMENT_ROLES, type RoleCode } from "./roles.js";

export const PAGE_ACCESS = {
  /** 员工管理：仅超管 */
  employees: Object.freeze([ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 薪资核算：财务 + 超管 */
  financePayroll: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 销售报表：财务 + 超管 + 门店管理层 */
  reportSales: Object.freeze(
    [ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] as readonly RoleCode[],
  ),
  /** 售后调整：资金敏感操作，财务 + 超管；门店管理层只在订单详情只读查看本店记录 */
  orderAdjustments: Object.freeze([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN] as readonly RoleCode[]),
  /** 资金日报：财务 + 超管 + 门店管理层，数据范围仍由 store.scope 控制 */
  fundsDaily: Object.freeze(
    [ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] as readonly RoleCode[],
  ),
} as const;

export type PageAccessKey = keyof typeof PAGE_ACCESS;

/** 页面访问入口 → 后端接口路径（供对齐测试与文档引用，避免各处硬编码路径）。 */
export const PAGE_ACCESS_ENDPOINTS: Record<PageAccessKey, string> = {
  employees: "/api/v1/employees",
  financePayroll: "/api/v1/finance/payroll",
  reportSales: "/api/v1/reports/sales",
  orderAdjustments: "/api/v1/order-adjustments",
  fundsDaily: "/api/v1/reports/funds-daily",
};
