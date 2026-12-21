/**
 * 管理端「考勤查询」页静态回归：只读查询页的口径锁定（2026-12-22）。
 *
 * 口径：管理端不写入、不介入考勤——页面只封装 board / summary 两个 GET，没有任何补卡、复核入口；
 * 写（attendance:manage）归门店（店长 / 经理 / 厨师长，副厨师长继承），
 * 总部职能域（超管 / 财务 / 未来总部角色）持 attendance:read 只读查看。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ROLE_CODES, effectivePermissionsOf, PAGE_VISIBILITY, PERMISSIONS } from "@restaurant/shared";
import { canAccessRoute, hasAnyPermission, type AccessIdentity } from "@/router/access";
import { adminChildrenRoutes } from "@/router/routes";

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8");
}

function identityOf(role: string): AccessIdentity {
  const permissions = [...effectivePermissionsOf(role as never)];
  return {
    hasPermission: (p) => hasAnyPermission(permissions, p),
    hasAnyRole: (r) => role === r,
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

  it("meta 声明两个权限码任一命中（manage 门店写 / read 总部只读），roles 与 PAGE_VISIBILITY.attendance 一致", () => {
    expect(route?.meta?.permissions).toEqual([
      PERMISSIONS.ATTENDANCE_MANAGE,
      PERMISSIONS.ATTENDANCE_READ,
    ]);
    expect(route?.meta?.roles).toEqual([...PAGE_VISIBILITY.attendance]);
  });

  it("准入矩阵：总部职能域（超管 / 财务）与门店管理层可进，普通员工不可进", () => {
    const meta = route!.meta!;
    for (const role of [
      ROLE_CODES.SUPER_ADMIN,
      ROLE_CODES.FINANCE,
      ROLE_CODES.STORE_MANAGER,
      ROLE_CODES.MANAGER,
      ROLE_CODES.HEAD_CHEF,
      ROLE_CODES.DEPUTY_HEAD_CHEF,
    ]) {
      expect(canAccessRoute(meta, identityOf(role)), `${role} 应可进入`).toBe(true);
    }
    expect(canAccessRoute(meta, identityOf(ROLE_CODES.STAFF))).toBe(false);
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
    expect(view).toContain("只读");
    expect(view).toContain("员工 App");
  });
});