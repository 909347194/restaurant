import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  POS_ACCESS,
  POS_ACCESS_PERMISSION,
  ROLE_CODES,
  effectivePermissionsOf,
} from "@restaurant/shared";

/**
 * 收银台总部账号「监管查看」口径（2026-12-25 用户确认）：
 * - 收银台是门店现场行为（开台/点单/收款/结账/清台/交班），归属门店职能线；
 * - 超管只在收银台监管查看，**不能收款**——`POS_ACCESS.cashier` 不含超管是设计意图；
 * - 以前端「只读说明 + 拦截」替代按钮无声置灰；交班记录只读仍走管理端。
 */
function readSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/${relativePath}`, import.meta.url)), "utf8");
}

describe("收银台权限矩阵：超管不持有门店现场写权限", () => {
  it("权限矩阵不把超管放进收银/开台线（设计意图，不是缺漏）", () => {
    expect(POS_ACCESS.cashier).not.toContain(ROLE_CODES.SUPER_ADMIN);
    expect(POS_ACCESS.floor).not.toContain(ROLE_CODES.SUPER_ADMIN);
    // 交班记录只读仍给超管（跨店监管），但那是管理端页面用的读权限
    expect(POS_ACCESS.shiftRead).toContain(ROLE_CODES.SUPER_ADMIN);
  });

  it("超管有效权限：无 pos:floor:write / pos:cashier:write，有 pos:shift:read", () => {
    const eff = effectivePermissionsOf(ROLE_CODES.SUPER_ADMIN);
    expect(eff.has(POS_ACCESS_PERMISSION.floor)).toBe(false);
    expect(eff.has(POS_ACCESS_PERMISSION.cashier)).toBe(false);
    expect(eff.has(POS_ACCESS_PERMISSION.shiftRead)).toBe(true);
  });

  it("店长/经理仍持收银写，前厅员工持开台写（门店现场不受影响）", () => {
    for (const role of [ROLE_CODES.STORE_MANAGER, ROLE_CODES.MANAGER]) {
      const eff = effectivePermissionsOf(role);
      expect(eff.has(POS_ACCESS_PERMISSION.cashier)).toBe(true);
      expect(eff.has(POS_ACCESS_PERMISSION.floor)).toBe(true);
    }
    expect(effectivePermissionsOf(ROLE_CODES.STAFF).has(POS_ACCESS_PERMISSION.floor)).toBe(true);
    expect(effectivePermissionsOf(ROLE_CODES.STAFF).has(POS_ACCESS_PERMISSION.cashier)).toBe(false);
  });
});

describe("收银台只读监管：页面给说明而不是无声置灰", () => {
  it("pos-access 判定「无门店写权限 + 有交班只读」为 oversightOnly", () => {
    const src = readSource("modules/auth/pos-access.ts");
    expect(src).toContain("!canFloor.value && !canCashier.value && canShiftRead.value");
    expect(src).toContain("POS_OVERSIGHT_HINT");
    expect(src).toContain("仅可查看");
  });

  it("桌台页：只读账号点桌直接说明原因，并显示横幅；开台扫码按钮不再出现", () => {
    const src = readSource("modules/session/views/TableMapView.vue");
    expect(src).toContain("usePosAccess()");
    expect(src).toContain("if (oversightOnly.value)");
    expect(src).toContain("v-if=\"oversightOnly\"");
    expect(src).toContain("POS_OVERSIGHT_HINT");
  });

  it("点单页：点菜/收款对只读账号给出原因，换桌并台与继续加菜按前厅写权限收口", () => {
    const src = readSource("modules/order/views/OrderView.vue");
    expect(src).toContain("usePosAccess()");
    expect(src).toContain("if (oversightOnly.value)");
    expect(src).toContain("v-if=\"oversightOnly\"");
    expect(src).toContain('<template v-if="canManageSoldOut">');
    expect(src).toContain('v-if="canManageSoldOut"');
    // 收款按钮仍禁用，但 title 说明原因（超管看得到「为什么」）
    expect(src).toContain("POS_CASHIER_DENIED_HINT");
  });
});
