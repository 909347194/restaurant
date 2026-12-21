/**
 * 门店工作台（店长工作台 / 厨师长工作台）独立窗口准入纯函数单测：不依赖 Electron。
 * 验证三重门禁（门店 / 门店管理层角色 / 至少一项权限）与工作台形态判定；
 * 真正的数据范围仍由后端 resolveStoreScope 强制，这里只验证「尽早失败、给出可读原因」。
 */
import { describe, expect, it } from "vitest";
import {
  checkManagerWindowAccess,
  resolveWorkbenchKind,
  type ManagerWindowIdentity,
} from "../shared/manager-gate.js";

const managerIdentity: ManagerWindowIdentity = {
  storeId: "store-1",
  roles: ["STORE_MANAGER"],
  permissions: ["menu:store:write"],
};

describe("checkManagerWindowAccess：门店工作台准入", () => {
  it("店长 + 本店 + 权限码齐全时放行，工作台形态为 manager", () => {
    expect(checkManagerWindowAccess("token", managerIdentity)).toEqual({
      ok: true,
      storeId: "store-1",
      workbench: "manager",
    });
  });

  it("经理放行且工作台形态为 manager", () => {
    const gate = checkManagerWindowAccess("token", { ...managerIdentity, roles: ["MANAGER"] });
    expect(gate).toEqual({ ok: true, storeId: "store-1", workbench: "manager" });
  });

  it("厨师长 / 副厨师长放行且工作台形态为 chef", () => {
    for (const role of ["HEAD_CHEF", "DEPUTY_HEAD_CHEF"] as const) {
      const gate = checkManagerWindowAccess("token", { ...managerIdentity, roles: [role] });
      expect(gate).toEqual({ ok: true, storeId: "store-1", workbench: "chef" });
    }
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

  it("非门店管理层角色拒绝（如普通员工）", () => {
    const gate = checkManagerWindowAccess("token", { ...managerIdentity, roles: ["STAFF"] });
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reason).toContain("厨师长");
  });

  it("门店管理层角色但无任何权限码拒绝（无可用页签）", () => {
    const gate = checkManagerWindowAccess("token", { ...managerIdentity, permissions: [] });
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reason).toContain("权限");
  });

  it("resolveWorkbenchKind：店长优先于厨师长（店长继承全部门店角色）", () => {
    expect(resolveWorkbenchKind(["STORE_MANAGER", "HEAD_CHEF"])).toBe("manager");
    expect(resolveWorkbenchKind(["DEPUTY_HEAD_CHEF"])).toBe("chef");
    expect(resolveWorkbenchKind(["FINANCE"])).toBeNull();
  });
});
