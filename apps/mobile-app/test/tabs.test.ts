import { describe, expect, it } from "vitest";
import { PERMISSIONS, ROLE_CODES, type AuthUser } from "@restaurant/shared";

import {
  canPublishAnnouncement,
  canViewSalesReport,
  isHeadquarters,
} from "@/src/core/permissions/access";
import { TAB_SPECS, isTabHidden, visibleTabs } from "@/src/core/navigation/tabs";

/**
 * 角色域 → App 视角（底栏规格表 / 权限助手）。纯函数，node 环境直接跑。
 * 口径：总部职能角色走独立总部视角；门店员工 / 店长保持原 5 格（含中央凸起点单）。
 */
function makeUser(roles: string[], permissions?: string[]): AuthUser {
  return {
    id: "u1",
    employeeNo: "10000000001",
    name: "测试用户",
    phone: "13800000000",
    roles: roles as AuthUser["roles"],
    permissions,
    storeId: null,
    orgUnitId: null,
    scopeStoreIds: [],
    status: "ACTIVE",
    mustChangePassword: false,
  };
}

describe("App 底栏规格表（tabs.ts）", () => {
  it("门店员工：首页 / 门店 / 点单(中央凸起) / 考勤 / 我，无数据与公告 Tab", () => {
    const user = makeUser([ROLE_CODES.STAFF], []);
    const tabs = visibleTabs(user);
    expect(tabs.map((tab) => tab.route)).toEqual([
      "index",
      "store",
      "ordering",
      "attendance",
      "me",
    ]);
    expect(tabs.find((tab) => tab.route === "ordering")?.placement).toBe("center");
    expect(tabs.filter((tab) => tab.placement === "center")).toHaveLength(1);
  });

  it("店长（门店域）：即使有 sales/report 权限，也不走总部底栏", () => {
    const user = makeUser(
      [ROLE_CODES.STORE_MANAGER],
      [PERMISSIONS.REPORT_SALES_READ, PERMISSIONS.ANNOUNCEMENT_PUBLISH],
    );
    expect(isHeadquarters(user)).toBe(false);
    expect(visibleTabs(user).map((tab) => tab.route)).toEqual([
      "index",
      "store",
      "ordering",
      "attendance",
      "me",
    ]);
    expect(isTabHidden("data", user)).toBe(true);
    expect(isTabHidden("ordering", user)).toBe(false);
  });

  it("总部（超管 / 财务，带 report:sales:read）：首页 / 门店 / 数据 / 公告 / 我，无点单无考勤、无凸起", () => {
    for (const role of [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.FINANCE]) {
      const user = makeUser([role], [PERMISSIONS.REPORT_SALES_READ]);
      expect(isHeadquarters(user)).toBe(true);
      const tabs = visibleTabs(user);
      expect(tabs.map((tab) => tab.route)).toEqual(["index", "store", "data", "announce", "me"]);
      expect(tabs.every((tab) => tab.placement === "normal")).toBe(true);
      expect(isTabHidden("ordering", user)).toBe(true);
      expect(isTabHidden("attendance", user)).toBe(true);
    }
  });

  it("总部角色但数据权限未授（如未来总部职能角色未配 report:sales:read）：数据 Tab 按权限隐藏", () => {
    // 服务端下发了权限集但不含 report:sales:read（旧令牌 permissions 缺省才会回退到角色口径）
    const user = makeUser([ROLE_CODES.FINANCE], [PERMISSIONS.ANNOUNCEMENT_PUBLISH]);
    expect(isHeadquarters(user)).toBe(true);
    expect(canViewSalesReport(user)).toBe(false);
    expect(visibleTabs(user).map((tab) => tab.route)).toEqual(["index", "store", "announce", "me"]);
    expect(isTabHidden("data", user)).toBe(true);
  });

  it("规格表自检：每个可见 Tab 的 route 不重复，且非总部视角至多一个 center", () => {
    const routes = TAB_SPECS.map((tab) => tab.route);
    expect(new Set(routes).size).toBe(routes.length);
    for (const role of Object.values(ROLE_CODES)) {
      const user = makeUser([role], [PERMISSIONS.REPORT_SALES_READ]);
      expect(
        visibleTabs(user).filter((tab) => tab.placement === "center").length,
      ).toBeLessThanOrEqual(1);
    }
  });
});

describe("权限助手（access.ts）", () => {
  it("isHeadquarters 只认角色域：总部角色为 true，门店角色为 false，未登录为 false", () => {
    for (const role of Object.values(ROLE_CODES)) {
      const expected = role === ROLE_CODES.SUPER_ADMIN || role === ROLE_CODES.FINANCE;
      expect(isHeadquarters(makeUser([role], []))).toBe(expected);
    }
    expect(isHeadquarters(null)).toBe(false);
  });

  it("canPublishAnnouncement 优先用服务端 permissions（有权限集时以服务端为准，不按角色猜）", () => {
    expect(
      canPublishAnnouncement(makeUser([ROLE_CODES.STAFF], [PERMISSIONS.ANNOUNCEMENT_PUBLISH])),
    ).toBe(true);
    expect(
      canPublishAnnouncement(makeUser([ROLE_CODES.STORE_MANAGER], [PERMISSIONS.REPORT_SALES_READ])),
    ).toBe(false);
    expect(
      canPublishAnnouncement(makeUser([ROLE_CODES.SUPER_ADMIN], [PERMISSIONS.REPORT_SALES_READ])),
    ).toBe(false);
  });

  it("canPublishAnnouncement 旧令牌无 permissions 时回退：总部域 + 店长可发，员工不可发", () => {
    expect(canPublishAnnouncement(makeUser([ROLE_CODES.SUPER_ADMIN]))).toBe(true);
    expect(canPublishAnnouncement(makeUser([ROLE_CODES.FINANCE]))).toBe(true);
    expect(canPublishAnnouncement(makeUser([ROLE_CODES.STORE_MANAGER]))).toBe(true);
    expect(canPublishAnnouncement(makeUser([ROLE_CODES.STAFF]))).toBe(false);
    expect(canPublishAnnouncement(makeUser([ROLE_CODES.MANAGER]))).toBe(false);
  });
});
