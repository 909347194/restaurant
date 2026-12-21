import { describe, expect, it } from "vitest";

import { unreadBadgeText } from "@/src/modules/chat/lib/format";

/**
 * 门店群未读角标文案（Tab 角标宽度有限，规则错了会显示成 0 或撑破布局）。
 */
describe("门店群未读角标", () => {
  it("0 / 负数 / 非数字都不显示", () => {
    expect(unreadBadgeText(0)).toBeNull();
    expect(unreadBadgeText(-3)).toBeNull();
    expect(unreadBadgeText(Number.NaN)).toBeNull();
  });

  it("1–99 原样显示", () => {
    expect(unreadBadgeText(1)).toBe("1");
    expect(unreadBadgeText(42)).toBe("42");
    expect(unreadBadgeText(99)).toBe("99");
  });

  it("超过 99 显示 99+", () => {
    expect(unreadBadgeText(100)).toBe("99+");
    expect(unreadBadgeText(1234)).toBe("99+");
  });

  it("小数向下取整（接口只给整数，防御性处理）", () => {
    expect(unreadBadgeText(2.9)).toBe("2");
    expect(unreadBadgeText(0.4)).toBeNull();
  });
});
