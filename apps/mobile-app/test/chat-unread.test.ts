import { describe, expect, it } from "vitest";

import { hqRoleBadge, unreadBadgeText } from "@/src/modules/chat/lib/format";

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

/**
 * 群聊气泡的角色角标：只有总部职能部门显示（总部-超管 / 总部-财务 / 未来的总部-人事），
 * 门店侧职称（店长 / 厨师长 / 经理 / 副厨师长 / 员工）一律不显示。
 */
describe("群聊角色角标（只标总部职能部门）", () => {
  it("总部角色：超管 → 总部-超管；财务 → 总部-财务", () => {
    expect(hqRoleBadge(["SUPER_ADMIN"])).toBe("总部-超管");
    expect(hqRoleBadge(["FINANCE"])).toBe("总部-财务");
  });

  it("门店角色全部不显示（含多角色：店长继承多个门店角色也不标）", () => {
    expect(hqRoleBadge(["STAFF"])).toBeNull();
    expect(hqRoleBadge(["MANAGER"])).toBeNull();
    expect(hqRoleBadge(["HEAD_CHEF"])).toBeNull();
    expect(hqRoleBadge(["DEPUTY_HEAD_CHEF"])).toBeNull();
    expect(hqRoleBadge(["STORE_MANAGER", "HEAD_CHEF", "MANAGER", "STAFF"])).toBeNull();
  });

  it("都没有角色 / 空数组 / undefined → 不显示", () => {
    expect(hqRoleBadge([])).toBeNull();
    expect(hqRoleBadge(undefined)).toBeNull();
  });

  it("同时带总部与门店角色 → 显示总部角标；多个总部角色取优先级高者", () => {
    expect(hqRoleBadge(["STORE_MANAGER", "FINANCE"])).toBe("总部-财务");
    expect(hqRoleBadge(["FINANCE", "SUPER_ADMIN"])).toBe("总部-超管");
  });

  it("未知角色码不会误标", () => {
    expect(hqRoleBadge(["HR_UNKNOWN"])).toBeNull();
  });
});
