/**
 * 店长工作台独立窗口准入纯函数单测：不依赖 Electron，验证三重门禁（门店/角色/权限码）。
 * 真正的数据范围仍由后端 dish service 强制，这里只验证"尽早失败、给出可读原因"。
 */
import { describe, expect, it } from "vitest";
import { checkManagerWindowAccess, type ManagerWindowIdentity } from "../electron/manager-window.js";

const managerIdentity: ManagerWindowIdentity = {
  storeId: "store-1",
  roles: ["STORE_MANAGER"],
  permissions: ["menu:store:write"],
};

describe("checkManagerWindowAccess：店长工作台准入", () => {
  it("店长 + 本店 + 权限码齐全时放行", () => {
    expect(checkManagerWindowAccess("token", managerIdentity)).toEqual({ ok: true, storeId: "store-1" });
  });

  it("无 token 拒绝（未登录）", () => {
    const gate = checkManagerWindowAccess(null, managerIdentity);
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reason).toContain("登录");
  });

  it("无身份快照拒绝", () => {
    const gate = checkManagerWindowAccess("token", null);
    expect(gate.ok).toBe(false);
  });

  it("总部账号（storeId 为空）拒绝，不能打开本店工作台", () => {
    const gate = checkManagerWindowAccess("token", { ...managerIdentity, storeId: null });
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reason).toContain("门店");
  });

  it("非店长角色拒绝（如普通员工）", () => {
    const gate = checkManagerWindowAccess("token", { ...managerIdentity, roles: ["STAFF"] });
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reason).toContain("店长");
  });

  it("店长角色但无门店菜品维护权限拒绝", () => {
    const gate = checkManagerWindowAccess("token", { ...managerIdentity, permissions: [] });
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reason).toContain("权限");
  });

  it("角色继承不靠前端推断：只有明确给出店长角色才放行", () => {
    // 服务端 roles 是已展开的最终角色集；staff+manager 不等于 store_manager
    const gate = checkManagerWindowAccess("token", {
      ...managerIdentity,
      roles: ["STAFF", "MANAGER"],
    });
    expect(gate.ok).toBe(false);
  });
});
