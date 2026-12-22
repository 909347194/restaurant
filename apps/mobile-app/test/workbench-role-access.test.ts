import { describe, expect, it } from "vitest";
import {
  ROLE_CODES,
  effectivePermissionsOf,
  type AuthUser,
  type RoleCode,
} from "@restaurant/shared";

import { visibleWorkbenchKeys } from "@/src/modules/workbench/visibility";

/**
 * 工作台 角色 × 入口 矩阵（纯函数，node 环境直接跑）。
 *
 * 用 effectivePermissionsOf(role) 当服务端下发的 permissions（与后端 loadPermissions 同一份角色基线），
 * 因此这里锁住的是「按真实 RBAC 算出来，各角色在工作台能看到哪些入口」。
 * 任何入口的 visible 谓词被改宽/改窄，这张表都会红。
 */
function userOf(role: RoleCode): AuthUser {
  const headquarters = role === ROLE_CODES.SUPER_ADMIN || role === ROLE_CODES.FINANCE;
  return {
    id: `u-${role}`,
    employeeNo: "10000000001",
    name: "测试用户",
    phone: "13800000000",
    roles: [role],
    permissions: [...effectivePermissionsOf(role)],
    // 门店角色绑定门店；总部职能域不绑定单店（与后端账号模型一致）
    storeId: headquarters ? null : "store-1",
    orgUnitId: null,
    scopeStoreIds: [],
    status: "ACTIVE",
    mustChangePassword: false,
  };
}

const keysOf = (role: RoleCode): string[] => visibleWorkbenchKeys(userOf(role));

describe("工作台入口可见性（roles × entries）", () => {
  it("员工：签到打卡 / 我的排班 / 公告 / 门店现场 / 顾客点单 / 工资；无任何管理入口与经营数据", () => {
    expect(keysOf(ROLE_CODES.STAFF)).toEqual([
      "attendance",
      "schedule",
      "announcement",
      "posTables",
      "ordering",
      "payroll",
    ]);
  });

  it("经理：+ 考勤管理、移动结账、经营数据；不排班（schedule:manage 属店长/厨师长线）", () => {
    expect(keysOf(ROLE_CODES.MANAGER)).toEqual([
      "attendance",
      "schedule",
      "attendanceManage",
      "announcement",
      "posTables",
      "posCheckout",
      "ordering",
      "salesReport",
      "payroll",
    ]);
  });

  it("厨师长 / 副厨师长：+ 考勤管理、排班与休息安排、经营数据；不收款（无 pos:cashier:write）", () => {
    const expected = [
      "attendance",
      "schedule",
      "attendanceManage",
      "shiftRequest",
      "announcement",
      "posTables",
      "ordering",
      "salesReport",
      "payroll",
    ];
    expect(keysOf(ROLE_CODES.HEAD_CHEF)).toEqual(expected);
    expect(keysOf(ROLE_CODES.DEPUTY_HEAD_CHEF)).toEqual(expected);
  });

  it("店长：门店入口全开（含排班、收款、经营数据）", () => {
    expect(keysOf(ROLE_CODES.STORE_MANAGER)).toEqual([
      "attendance",
      "schedule",
      "attendanceManage",
      "shiftRequest",
      "announcement",
      "posTables",
      "posCheckout",
      "ordering",
      "salesReport",
      "payroll",
    ]);
  });

  it("总部（财务 / 超管）：只保留公告 + 经营数据，不出现任何门店作业入口（含超管的 schedule:manage 排班入口）", () => {
    for (const role of [ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN]) {
      expect(keysOf(role)).toEqual(["announcement", "salesReport"]);
    }
  });

  it("排班（schedule:manage）只授店长 / 厨师长（副厨师长继承）：超管与财务都不持有", () => {
    const storeManager = userOf(ROLE_CODES.STORE_MANAGER);
    const headChef = userOf(ROLE_CODES.HEAD_CHEF);
    const deputy = userOf(ROLE_CODES.DEPUTY_HEAD_CHEF);
    const manager = userOf(ROLE_CODES.MANAGER);
    for (const user of [storeManager, headChef, deputy]) {
      expect(user.permissions).toContain("schedule:manage");
    }
    for (const user of [userOf(ROLE_CODES.SUPER_ADMIN), userOf(ROLE_CODES.FINANCE), manager]) {
      expect(user.permissions).not.toContain("schedule:manage");
    }
  });

  it("总部账号即便被单独授予 schedule:manage（旧令牌 / 账号级例外），工作台也不给排班入口", () => {
    const superAdmin = userOf(ROLE_CODES.SUPER_ADMIN);
    expect(superAdmin.storeId).toBeNull();
    const legacy = {
      ...superAdmin,
      permissions: [...(superAdmin.permissions ?? []), "schedule:manage"],
    };
    expect(visibleWorkbenchKeys(legacy)).toEqual(["announcement", "salesReport"]);
  });
  it("考勤由门店管理：读（attendance:read）+ 写（attendance:manage）都只授店长 / 经理 / 厨师长（副厨师长继承）；总部当前不持考勤权限", () => {
    for (const role of [
      ROLE_CODES.STORE_MANAGER,
      ROLE_CODES.MANAGER,
      ROLE_CODES.HEAD_CHEF,
      ROLE_CODES.DEPUTY_HEAD_CHEF,
    ] as const) {
      const user = userOf(role);
      // 读 / 写两码正交、都持有；工作台考勤管理入口可见
      expect(user.permissions).toContain("attendance:read");
      expect(user.permissions).toContain("attendance:manage");
      expect(visibleWorkbenchKeys(user)).toContain("attendanceManage");
    }
    for (const role of [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.FINANCE] as const) {
      const user = userOf(role);
      // 管理端按职能负责考勤，当前总部尚无该职能角色（未来「总部-人事」）：现有总部角色不持读 / 写
      expect(user.permissions).not.toContain("attendance:read");
      expect(user.permissions).not.toContain("attendance:manage");
      expect(visibleWorkbenchKeys(user)).not.toContain("attendanceManage");
    }
    const staff = userOf(ROLE_CODES.STAFF);
    expect(staff.permissions).not.toContain("attendance:manage");
    expect(staff.permissions).not.toContain("attendance:read");
  });

  it("未登录（user = null）：没有任何入口", () => {
    expect(visibleWorkbenchKeys(null)).toEqual([]);
  });
});
