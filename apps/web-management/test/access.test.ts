/**
 * 管理端准入判定单元测试（router/access.ts）+ 静态回归断言。
 *
 * 背景：管理端存在三套入口（路由守卫、侧边菜单、工作台快捷入口）与按钮级门槛，
 * 历史实现各写一套判定（部分按 PAGE_ACCESS 角色、部分按权限码且 AND 叠加），
 * 与后端 requirePermission（权限码任一命中，叠加账号级例外：授予/收回）不一致。
 * 本测试锁定统一口径：有 meta.permissions 只看权限码；无权限码才退回 meta.roles；
 * 账号级例外授予 → 放行，收回 → 拒绝。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  canAccessRoute,
  hasAnyPermission,
  hasAnyRole,
  type AccessIdentity,
  type RouteAccessMeta,
} from "@/router/access";
import { buildRouteMetaIndex } from "@/router/useCanVisit";
import { adminChildrenRoutes, routes } from "@/router/routes";
import {
  PAGE_ACCESS_PERMISSION,
  PAGE_VISIBILITY,
  PERMISSIONS,
  ROLE_DOMAINS,
} from "@restaurant/shared";

const PERM_A = "report:sales:read" as never;
const PERM_B = "funds:daily:read" as never;
const ROLE_MANAGER = "STORE_MANAGER" as never;
const ROLE_FINANCE = "FINANCE" as never;

/** 与 auth.store 同形状的身份：owned 为「角色基线 ∪ 授予 − 收回」后的有效权限 */
function identity(owned: { permissions?: string[]; roles?: string[] }): AccessIdentity {
  return {
    hasPermission: (p) => hasAnyPermission(owned.permissions, p),
    hasAnyRole: (r) => hasAnyRole(owned.roles, r),
  };
}

describe("hasAnyPermission / hasAnyRole 纯函数", () => {
  it("未声明要求时放行；空数组放行", () => {
    expect(hasAnyPermission([], undefined)).toBe(true);
    expect(hasAnyPermission([], [])).toBe(true);
    expect(hasAnyRole([], undefined)).toBe(true);
    expect(hasAnyRole([], [])).toBe(true);
  });

  it("单码 / 多码任一命中", () => {
    expect(hasAnyPermission([PERM_B], PERM_A)).toBe(false);
    expect(hasAnyPermission([PERM_A], [PERM_A, PERM_B])).toBe(true);
    expect(hasAnyPermission([PERM_B], [PERM_A, PERM_B])).toBe(true);
    expect(hasAnyPermission([], PERM_A)).toBe(false);
    expect(hasAnyPermission(undefined, PERM_A)).toBe(false);
  });

  it("角色任一命中", () => {
    expect(hasAnyRole([ROLE_MANAGER], [ROLE_FINANCE])).toBe(false);
    expect(hasAnyRole([ROLE_MANAGER], [ROLE_FINANCE, ROLE_MANAGER])).toBe(true);
    expect(hasAnyRole(undefined, [ROLE_FINANCE])).toBe(false);
  });
});

describe("canAccessRoute：权限码优先，roles 仅兜底", () => {
  const bothMeta: RouteAccessMeta = {
    permissions: PERM_A,
    roles: [ROLE_FINANCE],
  };

  it("声明 permissions：有权限码即放行，即使 roles 不含", () => {
    // 员工基线角色不在默认角色矩阵内，但被账号例外授予了权限码 → 必须放行
    const granted = identity({ permissions: [PERM_A], roles: ["STAFF"] });
    expect(canAccessRoute(bothMeta, granted)).toBe(true);
  });

  it("声明 permissions：有角色但权限码被收回 → 拒绝（不被 roles 兜底放行）", () => {
    // 财务角色在默认矩阵内，但该权限码被账号级收回 → 后端 403，前端也必须拒绝
    const revoked = identity({ permissions: [], roles: [ROLE_FINANCE] });
    expect(canAccessRoute(bothMeta, revoked)).toBe(false);
  });

  it("permissions 支持数组：任一命中即放行", () => {
    const meta: RouteAccessMeta = { permissions: [PERM_A, PERM_B] };
    expect(canAccessRoute(meta, identity({ permissions: [PERM_B] }))).toBe(true);
    expect(canAccessRoute(meta, identity({ permissions: [] }))).toBe(false);
  });

  it("无 permissions 时退回 roles；roles 也满足任一即可", () => {
    const roleOnly: RouteAccessMeta = { roles: [ROLE_FINANCE, ROLE_MANAGER] };
    expect(canAccessRoute(roleOnly, identity({ roles: [ROLE_MANAGER] }))).toBe(true);
    expect(canAccessRoute(roleOnly, identity({ roles: ["STAFF"] }))).toBe(false);
  });

  it("空 meta / 无声明：任何已登录身份通过", () => {
    const empty = identity({});
    expect(canAccessRoute(undefined, empty)).toBe(true);
    expect(canAccessRoute({}, empty)).toBe(true);
  });

  it("roleDomain 是 permissions 的附加门槛（AND），不是兜底：权限码 ∧ 角色域都满足才放行", () => {
    const meta: RouteAccessMeta = {
      permissions: PERMISSIONS.ANNOUNCEMENT_PUBLISH,
      roleDomain: ROLE_DOMAINS.HQ,
    };
    // 总部职能域（财务）有权限码 → 放行
    expect(
      canAccessRoute(
        meta,
        identity({ permissions: [PERMISSIONS.ANNOUNCEMENT_PUBLISH], roles: ["FINANCE"] }),
      ),
    ).toBe(true);
    // 超管（HQ 域）有权限码 → 放行
    expect(
      canAccessRoute(
        meta,
        identity({ permissions: [PERMISSIONS.ANNOUNCEMENT_PUBLISH], roles: ["SUPER_ADMIN"] }),
      ),
    ).toBe(true);
    // 店长（门店域）有权限码（种子已授予）→ 仍拒绝：web 公告管理只对总部职能域开放（方案 A）
    expect(
      canAccessRoute(
        meta,
        identity({ permissions: [PERMISSIONS.ANNOUNCEMENT_PUBLISH], roles: ["STORE_MANAGER"] }),
      ),
    ).toBe(false);
    // 多角色里只要含一个 HQ 角色 + 有权限码 → 放行
    expect(
      canAccessRoute(
        meta,
        identity({
          permissions: [PERMISSIONS.ANNOUNCEMENT_PUBLISH],
          roles: ["STORE_MANAGER", "FINANCE"],
        }),
      ),
    ).toBe(true);
    // HQ 角色但权限码被账号级收回 → 拒绝（权限码仍是第一门槛）
    expect(canAccessRoute(meta, identity({ permissions: [], roles: ["SUPER_ADMIN"] }))).toBe(false);
    // 普通员工被账号级例外授予权限码，但不是 HQ 域 → 拒绝
    expect(
      canAccessRoute(
        meta,
        identity({ permissions: [PERMISSIONS.ANNOUNCEMENT_PUBLISH], roles: ["STAFF"] }),
      ),
    ).toBe(false);
  });
});

/** 读取源码（相对 apps/web-management） */
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8");
}

describe("静态回归：三套入口同源判定", () => {
  it("守卫、侧边菜单都经 canAccessRoute", () => {
    expect(src("router/guard.ts")).toMatch(/canAccessRoute\(to\.meta,\s*auth\)/);
    expect(src("layouts/AdminLayout.vue")).toMatch(/canAccessRoute\(r\.meta,\s*authStore\)/);
  });

  it("三个工作台的快捷入口都经 useCanVisit 过滤，不按角色白名单", () => {
    for (const f of [
      "modules/dashboard/views/StoreWorkbench.vue",
      "modules/dashboard/views/StaffWelcome.vue",
      "modules/dashboard/views/FinanceWorkbench.vue",
    ]) {
      const text = src(f);
      expect(text, f).toMatch(/useCanVisit/);
      expect(text, f).toMatch(/canVisit\(s\.name\)/);
      expect(text, f).not.toMatch(/PAGE_VISIBILITY|PAGE_ACCESS|ROLE_CODES/);
    }
  });

  it("超级管理员工作台同样经 useCanVisit 过滤快捷入口与指标卡下钻（四个工作台同一口径）", () => {
    const text = src("modules/dashboard/views/SuperAdminWorkbench.vue");
    expect(text).toMatch(/useCanVisit/);
    expect(text).toMatch(/canVisit\(s\.name\)/);
    expect(text).not.toMatch(/PAGE_VISIBILITY|PAGE_ACCESS|ROLE_CODES/);
    for (const f of [
      "modules/dashboard/views/StoreWorkbench.vue",
      "modules/dashboard/views/FinanceWorkbench.vue",
    ]) {
      expect(src(f), f).toMatch(/MetricCard[^>]*:to="target\(/);
    }
  });

  it("界面不直接用 window.confirm / window.alert，确认统一走 ConfirmDialog", () => {
    for (const rel of [
      "modules/finance/views/PayrollRosterView.vue",
      "modules/permission/views/PermissionMatrixView.vue",
      "modules/store/components/ConsumerSettingsDialog.vue",
      "modules/announcement/views/AnnouncementView.vue",
    ]) {
      const text = src(rel);
      expect(text, rel).not.toMatch(/window\.confirm|window\.alert|window\.prompt/);
      expect(text, rel).toMatch(/ConfirmDialog|useConfirm/);
    }
  });

  it("页面内按钮门槛不再用 hasAnyRole(PAGE_ACCESS.*)，统一按权限码", () => {
    for (const f of [
      "modules/order/views/OrderView.vue",
      "modules/print/views/PrintTasksView.vue",
      "modules/print/views/PrintersView.vue",
      "modules/settlement/views/SettlementsView.vue",
      "modules/stock/views/InventoryView.vue",
      "modules/stock/views/PurchaseView.vue",
      "modules/stock/views/InventoryCountView.vue",
      "modules/store/views/TableManageView.vue",
    ]) {
      const text = src(f);
      expect(text, f).not.toMatch(/hasAnyRole\(/);
      expect(text, f).toMatch(/hasPermission\(PAGE_ACCESS_PERMISSION\./);
    }
  });

  it("报表页跨店判定由 GET /stores 返回范围决定，不按角色重算、不按 user.storeId 二次过滤", () => {
    for (const f of [
      "modules/report/views/ReportView.vue",
      "modules/report/views/FundsDailyView.vue",
      "modules/report/views/CostView.vue",
    ]) {
      const text = src(f);
      expect(text, f).not.toMatch(/isCrossStore\s*=\s*computed\(\(\)\s*=>\s*.*hasAnyRole/);
      expect(text, f).not.toMatch(/user\?\.storeId/);
      expect(text, f).toMatch(
        /storeList\s*=\s*computed\(\(\)\s*=>\s*stores\.value\s*\?\?\s*\[\]\)/,
      );
      expect(text, f).toMatch(
        /isCrossStore\s*=\s*computed\(\(\)\s*=>\s*storeList\.value\.length\s*>\s*1\)/,
      );
    }
  });
});
describe("路由表元索引：子路由继承父级门槛", () => {
  const index = buildRouteMetaIndex(routes);

  it("/kds 的角色门槛声明在父路由上，子路由 kds 继承到全员可见的角色集合", () => {
    const meta = index.get("kds");
    expect(meta?.roles).toEqual([...PAGE_VISIBILITY.kds]);
    expect(meta?.roles).toEqual([...(PAGE_VISIBILITY.kds as readonly string[])]);
    expect(canAccessRoute(meta, identity({ roles: ["STAFF"] }))).toBe(true);
  });

  it("合成路由：父级 roles 向下继承，子级同名字段覆盖父级（与 vue-router 的 to.meta 一致）", () => {
    const synth = buildRouteMetaIndex([
      {
        path: "/guard",
        meta: { roles: [ROLE_FINANCE] },
        children: [
          { path: "", name: "guarded-child", meta: { title: "子页" } },
          { path: "open", name: "overridden-child", meta: { roles: [ROLE_MANAGER] } },
        ],
      },
    ] as never);
    expect(canAccessRoute(synth.get("guarded-child"), identity({ roles: ["STAFF"] }))).toBe(false);
    expect(canAccessRoute(synth.get("guarded-child"), identity({ roles: [ROLE_FINANCE] }))).toBe(
      true,
    );
    expect(canAccessRoute(synth.get("overridden-child"), identity({ roles: [ROLE_FINANCE] }))).toBe(
      false,
    );
    expect(canAccessRoute(synth.get("overridden-child"), identity({ roles: [ROLE_MANAGER] }))).toBe(
      true,
    );
  });

  it("带权限码的页面索引到的是权限码（而非仅角色）", () => {
    for (const [name, perm] of [
      ["report-sales", PAGE_ACCESS_PERMISSION.reportSales],
      ["funds-daily", PAGE_ACCESS_PERMISSION.fundsDaily],
      ["report-cost", PAGE_ACCESS_PERMISSION.reportCost],
      ["finance-settlements", PAGE_ACCESS_PERMISSION.dailySettlementRead],
    ] as const) {
      const meta = index.get(name);
      expect(meta?.permissions, name).toEqual(perm);
      // 被账号例外授予权限码的员工（无默认角色）应放行
      expect(
        canAccessRoute(meta, identity({ permissions: [perm as string], roles: ["STAFF"] })),
      ).toBe(true);
    }
  });

  it("公告管理路由：权限码 announcement:publish ∧ HQ 角色域（财务/超管可见，店长不可见）", () => {
    const meta = index.get("announcements");
    expect(meta?.permissions).toBe(PERMISSIONS.ANNOUNCEMENT_PUBLISH);
    expect(meta?.roleDomain).toBe(ROLE_DOMAINS.HQ);
    const perm = PERMISSIONS.ANNOUNCEMENT_PUBLISH as string;
    expect(canAccessRoute(meta, identity({ permissions: [perm], roles: ["FINANCE"] }))).toBe(true);
    expect(canAccessRoute(meta, identity({ permissions: [perm], roles: ["SUPER_ADMIN"] }))).toBe(
      true,
    );
    expect(canAccessRoute(meta, identity({ permissions: [perm], roles: ["STORE_MANAGER"] }))).toBe(
      false,
    );
    expect(canAccessRoute(meta, identity({ permissions: [perm], roles: ["STAFF"] }))).toBe(false);
    expect(canAccessRoute(meta, identity({ permissions: [], roles: ["FINANCE"] }))).toBe(false);
  });

  it("侧边菜单分组：每个页面都声明 group，且分组都在 AdminLayout 的展示顺序里登记（不会被排到末尾）", () => {
    const layout = src("layouts/AdminLayout.vue");
    const orderBlock = layout.match(/MENU_GROUP_ORDER = \[([\s\S]*?)\]/);
    expect(orderBlock, "MENU_GROUP_ORDER").toBeTruthy();
    const registered = new Set(
      [...orderBlock![1]!.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1] as string),
    );
    for (const r of adminChildrenRoutes) {
      if ((r.meta as { hidden?: boolean } | undefined)?.hidden) continue;
      const group = (r.meta as { group?: string } | undefined)?.group;
      expect(group, String(r.name)).toBeTruthy();
      expect(registered.has(group!), `${String(r.name)} → ${group}`).toBe(true);
    }
  });

  it("工作台快捷入口引用的路由名都在路由表中", () => {
    for (const name of [
      "orders",
      "store-menu",
      "stock-inventories",
      "kds",
      "report-sales",
      "funds-daily",
      "store-tables",
      "finance-settlements",
      "print-tasks",
      "finance-adjustments",
      "finance-payroll",
      "finance-payroll-roster",
      "report-cost",
    ]) {
      expect(index.has(name), name).toBe(true);
    }
  });
});
