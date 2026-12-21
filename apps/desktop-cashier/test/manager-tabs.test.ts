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
 * 店长工作台二级页签可见性：
 * - 页签按权限码显隐，没权限的页签不出现；
 * - 库存页签登录即有（读），写按钮另判码；
 * - 当前页签在权限变化后回落到第一个可见页签。
 */
describe("店长工作台页签可见性", () => {
  it("权限集齐全时四个页签按定义顺序出现", () => {
    const keys = visibleManagerTabs([
      PERMISSIONS.MENU_STORE_WRITE,
      PERMISSIONS.SETTLEMENT_READ,
      PERMISSIONS.PRINT_MANAGE,
    ]).map((t) => t.key);
    expect(keys).toEqual(["dish", "settlement", "print", "stock"]);
  });

  it("店长默认只持菜单写/日结读/打印管理时，四个页签都可见（库存登录即有）", () => {
    const keys = visibleManagerTabs([
      PERMISSIONS.MENU_STORE_WRITE,
      PERMISSIONS.SETTLEMENT_READ,
      PERMISSIONS.PRINT_MANAGE,
    ]).map((t) => t.key);
    expect(keys).toContain("stock");
  });

  it("没有任何权限码时仍只剩库存页签，不会渲染空页签", () => {
    const keys = visibleManagerTabs([]).map((t) => t.key);
    expect(keys).toEqual(["stock"]);
  });

  it("仅菜单权限时：本店菜品可见，日结/打印不可见", () => {
    const keys = visibleManagerTabs([PERMISSIONS.MENU_STORE_WRITE]).map((t) => t.key);
    expect(keys).toEqual(["dish", "stock"]);
  });

  it("canViewTab：权限码数组是『任一命中』而非全部命中", () => {
    const dish = MANAGER_TABS.find((t) => t.key === "dish")!;
    expect(canViewTab(dish, [PERMISSIONS.MENU_STORE_WRITE])).toBe(true);
    expect(canViewTab(dish, [PERMISSIONS.MENU_PRICE_WRITE])).toBe(true);
    expect(canViewTab(dish, [])).toBe(false);
  });

  it("日结写按钮：settlement:lock 或 pos:daily:write 任一", () => {
    expect(canWriteSettlement([PERMISSIONS.SETTLEMENT_LOCK])).toBe(true);
    expect(canWriteSettlement([PERMISSIONS.POS_DAILY_WRITE])).toBe(true);
    expect(canWriteSettlement([PERMISSIONS.SETTLEMENT_READ])).toBe(false);
  });

  it("采购/盘点写按钮按各自权限码判定", () => {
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
    // 没有任何权限码（理论上不会出现，但仍要兜住）
    expect(resolveActiveTab("dish", [])).toBe("stock");
  });
});
