/**
 * 门店工作台二级页签的可见性纯函数（可单测，不依赖 Electron/Vue）。
 *
 * 页签不是「所有身份都一样」：按设备身份的权限码显隐——
 * - 本店菜品：菜单维护 / 改价任一（店长/厨师长有菜单维护，经理没有 → 自动隐藏）；
 * - 日结：settlement:read（列表/详情），写按钮另判 settlement:lock 或 pos:daily:write；
 * - 打印：print:manage（打印任务整组路由级码）；
 * - 库存与采购：stock:purchase:read 或 stock:adjust:write 任一（店长/经理/厨师长/副厨师长有 → 可见）。
 *   该页签承载「录入收集」：采购建单（stock:purchase:write）+ 盘点录入（stock:adjust:write）；
 *   核对（采购审核入库、盘点核对）只在 web 管理端，桌面端不提供入口。
 *
 * 没权限的页签不显示（后端 403 仍兜底）；这里只是交互层。
 */
import { PERMISSIONS, type PermissionCode } from "@restaurant/shared";

export type ManagerTabKey = "dish" | "settlement" | "print" | "stock";

export interface ManagerTabDef {
  key: ManagerTabKey;
  label: string;
  /** 任一权限码命中即显示该页签 */
  permissions: readonly PermissionCode[];
}

export const MANAGER_TABS: readonly ManagerTabDef[] = Object.freeze([
  {
    key: "dish",
    label: "本店菜品",
    permissions: [PERMISSIONS.MENU_STORE_WRITE, PERMISSIONS.MENU_PRICE_WRITE] as const,
  },
  {
    key: "settlement",
    label: "日结",
    permissions: [PERMISSIONS.SETTLEMENT_READ] as const,
  },
  {
    key: "print",
    label: "打印",
    permissions: [PERMISSIONS.PRINT_MANAGE] as const,
  },
  {
    key: "stock",
    label: "库存与采购",
    permissions: [PERMISSIONS.STOCK_PURCHASE_READ, PERMISSIONS.STOCK_ADJUST_WRITE] as const,
  },
]);

/** 身份权限码是否命中该页签（空权限集 = 登录即可） */
export function canViewTab(tab: ManagerTabDef, permissions: readonly PermissionCode[]): boolean {
  if (tab.permissions.length === 0) return true;
  return tab.permissions.some((p) => permissions.includes(p));
}

/** 当前身份可见的页签（保持定义顺序） */
export function visibleManagerTabs(permissions: readonly PermissionCode[]): ManagerTabDef[] {
  return MANAGER_TABS.filter((tab) => canViewTab(tab, permissions));
}

/** 页签在任意合法权限集下最终落到哪个（默认第一个可见页签） */
export function resolveActiveTab(
  preferred: ManagerTabKey | null,
  permissions: readonly PermissionCode[],
): ManagerTabKey | null {
  const visible = visibleManagerTabs(permissions);
  const first = visible[0];
  if (!first) return null;
  if (preferred && visible.some((t) => t.key === preferred)) return preferred;
  return first.key;
}

/** 日结写（锁定/反结）：settlement:lock 或 pos:daily:write 任一（与后端 requirePermission 两码任一一致） */
export function canWriteSettlement(permissions: readonly PermissionCode[]): boolean {
  return (
    permissions.includes(PERMISSIONS.SETTLEMENT_LOCK) ||
    permissions.includes(PERMISSIONS.POS_DAILY_WRITE)
  );
}

/** 采购建单（收集）：stock:purchase:write（审核入库在管理端，桌面端不提供） */
export function canWritePurchase(permissions: readonly PermissionCode[]): boolean {
  return permissions.includes(PERMISSIONS.STOCK_PURCHASE_WRITE);
}

/** 盘点录入（收集）：stock:adjust:write（核对确认/驳回在管理端，桌面端不提供） */
export function canWriteAdjust(permissions: readonly PermissionCode[]): boolean {
  return permissions.includes(PERMISSIONS.STOCK_ADJUST_WRITE);
}
