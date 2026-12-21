/**
 * 门店菜品写入门槛收口：web 端对门店管理层只读（写归 desktop 店长工作台）。
 *
 * 这是「入口收口」而非后端硬拦：
 * - 权限码 menu:store:write / menu:price:write 仍默认授给门店管理层（desktop 同接口要用）；
 * - web 页的三个写判定 = 权限码 ∧ 总部角色（WEB_STORE_MENU_WRITE_ROLES = [SUPER_ADMIN]）。
 * 本测试锁定语义常量与页面写法，防止将来又用回「只看权限码」。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PERMISSIONS, ROLE_CODES, WEB_STORE_MENU_WRITE_ROLES } from "@restaurant/shared";

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8");
}

describe("WEB_STORE_MENU_WRITE_ROLES 语义常量", () => {
  it("只有超管（总部菜品管理员）在 web 门店菜品页可写", () => {
    expect([...WEB_STORE_MENU_WRITE_ROLES]).toEqual([ROLE_CODES.SUPER_ADMIN]);
  });

  it("不含门店管理层角色（店长/经理/厨师长/副厨师长）", () => {
    for (const role of ["STORE_MANAGER", "MANAGER", "HEAD_CHEF", "DEPUTY_HEAD_CHEF"]) {
      expect(WEB_STORE_MENU_WRITE_ROLES as readonly string[]).not.toContain(role);
    }
  });
});

describe("StoreMenuView 写入口收口（静态回归）", () => {
  const view = src("modules/store/views/StoreMenuView.vue");

  it("写判定同时看权限码与总部角色：canWriteInWeb = hasAnyRole(常量) && hasPermission(MENU_STORE_WRITE)", () => {
    expect(view).toContain("WEB_STORE_MENU_WRITE_ROLES");
    expect(view).toMatch(/auth\.hasAnyRole\(WEB_STORE_MENU_WRITE_ROLES\)/);
    expect(view).toMatch(/auth\.hasPermission\(PERMISSIONS\.MENU_STORE_WRITE\)/);
  });

  it("改价 / 上下架 / 沽清三个按钮都以 canWriteInWeb 为前提，不再单看权限码", () => {
    // 三个 computed 都以 canWriteInWeb 收口
    expect(view).toMatch(/const canEditPrice = computed\(\s*\(\)\s*=>\s*canWriteInWeb\.value\s*&&/)
    expect(view).toMatch(/const canManageMenu = computed\(\(\)\s*=>\s*canWriteInWeb\.value\)/)
    expect(view).toMatch(/const canChangeStatus = computed\(\(\)\s*=>\s*canWriteInWeb\.value\)/)
    // 不再出现「仅凭 MENU_PRICE_WRITE / MENU_STORE_WRITE / POS_FLOOR_WRITE 就可写」的旧判定
    expect(view).not.toMatch(/computed\(\(\)\s*=>\s*auth\.hasPermission\(PERMISSIONS\.MENU_PRICE_WRITE\)\)/)
    expect(view).not.toMatch(/computed\(\(\)\s*=>\s*auth\.hasPermission\(PERMISSIONS\.MENU_STORE_WRITE\)\)/)
    expect(view).not.toMatch(/POS_FLOOR_WRITE/)
  });

  it("页面顶部有只读提示文案，指向收银台店长工作台", () => {
    expect(view).toContain("店长工作台 · 本店菜品");
  });

  it("门店管理层仍可看本店菜单（路由可见性不变）", () => {
    const routes = src("router/routes.ts");
    expect(routes).toContain("PAGE_VISIBILITY.storeMenu");
  });
});

describe("权限码仍默认授给门店管理层（desktop 店长工作台走同一套接口）", () => {
  it("MENU_STORE_WRITE / MENU_PRICE_WRITE 的权限码值不变", () => {
    expect(PERMISSIONS.MENU_STORE_WRITE).toBe("menu:store:write");
    expect(PERMISSIONS.MENU_PRICE_WRITE).toBe("menu:price:write");
  });
});
