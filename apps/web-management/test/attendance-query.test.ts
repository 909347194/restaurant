/**
 * 管理端「考勤查询」页静态回归：考勤按职能授权 + 只读查询（2026-12-22）。
 *
 * 口径：考勤由门店管理（attendance:read 看板 / 工时汇总 + attendance:manage 补卡 / 复核，两枚码都只授门店管理层）；
 * 管理端按职能负责考勤，当前总部尚无负责考勤的职能角色（未来「总部-人事」）：
 * - 管理端页面准入 = attendance:read ∧ 总部职能域（roleDomain: HQ），不写 meta.roles、不进 PAGE_VISIBILITY；
 * - 现有总部角色（超管 / 财务）不持 attendance:read → 暂不可见；该职能落地并授予后自动出现；
 * - 门店管理层虽持 attendance:read，但属门店域，不进管理端这页；
 * - 页面只封装 board / summary 两个 GET，没有任何补卡 / 复核入口（管理端不写入、不介入）。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ROLE_CODES, ROLE_DOMAINS, effectivePermissionsOf, PERMISSIONS } from "@restaurant/shared";
import {
  canAccessRoute,
  hasAnyPermission,
  hasAnyRole,
  type AccessIdentity,
} from "@/router/access";
import { adminChildrenRoutes } from "@/router/routes";

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8");
}

/** 与 auth.store 同形状的身份：owned 为「角色基线 ∪ 授予 − 收回」后的有效权限 */
function identity(roles: string[], extraPermissions: string[] = []): AccessIdentity {
  const permissions = [
    ...new Set([...effectivePermissionsOf(roles[0] as never), ...extraPermissions]),
  ];
  return {
    hasPermission: (p) => hasAnyPermission(permissions, p),
    hasAnyRole: (r) => hasAnyRole(roles, r),
  };
}

const route = adminChildrenRoutes.find((r) => r.name === "attendance-records");

describe("路由：考勤查询（attendance/records）", () => {
  it("挂在「组织与人员」分组，单店型（requireStore）", () => {
    expect(route?.path).toBe("attendance/records");
    expect(route?.meta?.group).toBe("组织与人员");
    expect(route?.meta?.title).toBe("考勤查询");
    expect(route?.meta?.requireStore).toBe(true);
  });

  it("准入按职能：permissions 只写 attendance:read，roleDomain 锁总部职能域，不写 roles 静态角色快照", () => {
    expect(route?.meta?.permissions).toEqual(PERMISSIONS.ATTENDANCE_READ);
    expect(route?.meta?.roleDomain).toBe(ROLE_DOMAINS.HQ);
    expect(route?.meta?.roles).toBeUndefined();
  });

  it("总部按职能授权：现有总部角色不可进；总部域被授予 attendance:read 后可进；门店管理层持读码也不进管理端页", () => {
    const meta = route!.meta!;
    // 现有总部角色不持 attendance:read（考勤按职能归未来「总部-人事」）
    expect(canAccessRoute(meta, identity([ROLE_CODES.SUPER_ADMIN]))).toBe(false);
    expect(canAccessRoute(meta, identity([ROLE_CODES.FINANCE]))).toBe(false);
    // 模拟未来总部职能（总部域账号被授予 attendance:read）→ 可见
    expect(
      canAccessRoute(meta, identity([ROLE_CODES.SUPER_ADMIN], [PERMISSIONS.ATTENDANCE_READ])),
    ).toBe(true);
    // 门店管理层持有 attendance:read（App 用），但属门店域 → 不进管理端这页
    for (const role of [
      ROLE_CODES.STORE_MANAGER,
      ROLE_CODES.MANAGER,
      ROLE_CODES.HEAD_CHEF,
      ROLE_CODES.DEPUTY_HEAD_CHEF,
    ]) {
      const id = identity([role]);
      expect(id.hasPermission(PERMISSIONS.ATTENDANCE_READ), `${role} 应持 read`).toBe(true);
      expect(canAccessRoute(meta, id), `${role} 不应进管理端考勤查询`).toBe(false);
    }
    // 普通员工不可进
    expect(canAccessRoute(meta, identity([ROLE_CODES.STAFF]))).toBe(false);
  });
});

describe("只读约束（静态回归）：没有任何写入口", () => {
  const api = src("modules/attendance/api/attendance.api.ts");
  const view = src("modules/attendance/views/AttendanceQueryView.vue");

  it("接口封装只有 board / summary 两个 GET，不含 patch / review / post", () => {
    expect(api).toContain('"/attendance/manage/board"');
    expect(api).toContain('"/attendance/manage/summary"');
    expect(api).not.toMatch(/\/manage\/patch/);
    expect(api).not.toMatch(/\/manage\/review/);
    expect(api).not.toMatch(/\.post\s*\(/);
  });

  it("页面不调用补卡 / 复核接口，也不直接发 POST", () => {
    expect(view).not.toMatch(/attendanceApi\.(patch|review)/);
    expect(view).not.toMatch(/http\.post/);
    expect(view).not.toMatch(/补卡原因|复核通过|确认补卡/);
  });

  it("页面有只读说明，写明补卡与复核在员工 App 完成", () => {
    expect(view).toContain("总部考勤查询（只读）");
    expect(view).toContain("员工 App");
  });
});