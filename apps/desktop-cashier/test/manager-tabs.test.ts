import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "@restaurant/shared";
import {
  MANAGER_TABS,
  canViewTab,
  canWriteAdjust,
  canWritePurchase,
  canWriteSettlement,
  resolveActiveTab,
  visibleManagerTabs,
} from "@/modules/store/manager-tabs";

/**
 * 门店工作台二级页签可见性：
 * - 页签按权限码显隐，没权限的页签不出现；
 * - 库存与采购页签按 stock:purchase:read / stock:adjust:write 显隐（门店管理层有 → 可见）；
 * - 当前页签在权限变化后回落到第一个可见页签。
 */
describe("门店工作台页签可见性", () => {
  const fullPerms = [
    PERMISSIONS.MENU_STORE_WRITE,
    PERMISSIONS.SETTLEMENT_READ,
    PERMISSIONS.PRINT_MANAGE,
    PERMISSIONS.STOCK_PURCHASE_READ,
    PERMISSIONS.STOCK_ADJUST_WRITE,
  ];

  it("权限集齐全时四个页签按定义顺序出现", () => {
    const keys = visibleManagerTabs(fullPerms).map((t) => t.key);
    expect(keys).toEqual(["dish", "settlement", "print", "stock"]);
  });

  it("店长默认权限含库存写时库存页签可见", () => {
    const keys = visibleManagerTabs([
      PERMISSIONS.MENU_STORE_WRITE,
      PERMISSIONS.SETTLEMENT_READ,
      PERMISSIONS.PRINT_MANAGE,
      PERMISSIONS.STOCK_PURCHASE_READ,
    ]).map((t) => t.key);
    expect(keys).toContain("stock");
  });

  it("没有任何权限码时不渲染任何页签（准入层已先拦）", () => {
    expect(visibleManagerTabs([])).toEqual([]);
  });

  it("仅菜单权限时：本店菜品可见，日结/打印/库存不可见", () => {
    const keys = visibleManagerTabs([PERMISSIONS.MENU_STORE_WRITE]).map((t) => t.key);
    expect(keys).toEqual(["dish"]);
  });

  it("canViewTab：权限码数组是『任一命中』而非全部命中", () => {
    const dish = MANAGER_TABS.find((t) => t.key === "dish")!;
    expect(canViewTab(dish, [PERMISSIONS.MENU_STORE_WRITE])).toBe(true);
    expect(canViewTab(dish, [PERMISSIONS.MENU_PRICE_WRITE])).toBe(true);
    expect(canViewTab(dish, [])).toBe(false);
    const stock = MANAGER_TABS.find((t) => t.key === "stock")!;
    expect(canViewTab(stock, [PERMISSIONS.STOCK_ADJUST_WRITE])).toBe(true);
    expect(canViewTab(stock, [PERMISSIONS.STOCK_PURCHASE_READ])).toBe(true);
  });

  it("日结写按钮：settlement:lock 或 pos:daily:write 任一", () => {
    expect(canWriteSettlement([PERMISSIONS.SETTLEMENT_LOCK])).toBe(true);
    expect(canWriteSettlement([PERMISSIONS.POS_DAILY_WRITE])).toBe(true);
    expect(canWriteSettlement([PERMISSIONS.SETTLEMENT_READ])).toBe(false);
  });

  it("采购/盘点写按钮按各自权限码判定（录入在桌面端、核对在 web）", () => {
    expect(canWritePurchase([PERMISSIONS.STOCK_PURCHASE_WRITE])).toBe(true);
    expect(canWritePurchase([PERMISSIONS.STOCK_PURCHASE_READ])).toBe(false);
    expect(canWriteAdjust([PERMISSIONS.STOCK_ADJUST_WRITE])).toBe(true);
    expect(canWriteAdjust([PERMISSIONS.STOCK_PURCHASE_READ])).toBe(false);
  });

  it("resolveActiveTab：当前页签仍可见则保持，否则回落到第一个可见页签", () => {
    const perms = [PERMISSIONS.MENU_STORE_WRITE, PERMISSIONS.PRINT_MANAGE];
    expect(resolveActiveTab("print", perms)).toBe("print");
    // 无日结读权限，切到日结会被回落
    expect(resolveActiveTab("settlement", perms)).toBe("dish");
    expect(resolveActiveTab(null, perms)).toBe("dish");
    // 没有任何权限码：无可见页签 → null（准入层不应放进来）
    expect(resolveActiveTab("dish", [])).toBeNull();
  });
});
