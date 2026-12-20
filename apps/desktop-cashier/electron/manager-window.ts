/**
 * 店长工作台独立窗口的准入纯函数（可单测，不依赖 Electron）。
 *
 * 桌面端原则上只登录店长账号，但服务端权限配置可能变化；打开窗口时以主进程身份快照
 * （auth:bootstrap 同源）做一次自检：有门店、店长角色、门店菜品维护权限，三者缺一不可。
 * 真正的数据范围仍由后端 dish service 用 resolveStoreScope/assertStoreInScope 强制，
 * 这里只是"尽早失败、给出可读原因"，不作为安全边界的唯一一道。
 */
import { PERMISSIONS, ROLE_CODES, type PermissionCode, type RoleCode } from "@restaurant/shared";

export interface ManagerWindowIdentity {
  storeId: string | null;
  roles: readonly RoleCode[];
  permissions: readonly PermissionCode[];
}

export type ManagerWindowGate =
  | { ok: true; storeId: string }
  | { ok: false; reason: string };

export function checkManagerWindowAccess(
  token: string | null,
  identity: ManagerWindowIdentity | null,
): ManagerWindowGate {
  if (!token) return { ok: false, reason: "尚未登录，请先在收银台用店长工号登录" };
  if (!identity) return { ok: false, reason: "身份信息未就绪，请重新登录后再打开" };
  if (!identity.storeId) return { ok: false, reason: "当前账号未绑定门店，不能打开本店工作台" };
  if (!identity.roles.includes(ROLE_CODES.STORE_MANAGER)) {
    return { ok: false, reason: "仅店长账号可打开本店工作台" };
  }
  if (!identity.permissions.includes(PERMISSIONS.MENU_STORE_WRITE)) {
    return { ok: false, reason: "当前账号无门店菜品维护权限，请联系总部开通" };
  }
  return { ok: true, storeId: identity.storeId };
}
