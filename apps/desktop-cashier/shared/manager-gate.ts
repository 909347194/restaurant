/**
 * 门店工作台（店长工作台 / 厨师长工作台）独立窗口的准入纯函数（可单测，不依赖 Electron）。
 *
 * 口径（2026-12-21 用户拍板）：
 * - 采购、盘点由「店长/经理」与「厨师长（含副厨师长）」负责，都在 desktop 工作台录入（收集信息）：
 *   店长/经理 → 店长工作台；厨师长/副厨师长 → 厨师长工作台；
 * - 核对在 web 管理端（采购审核入库、盘点单核对确认 / 驳回），桌面端不提供核对按钮，
 *   后端另有来源端硬拦（stock.service 的 assertWriteSource）。
 *
 * 打开窗口时以主进程身份快照（auth:bootstrap 同源）做一次自检：有门店 + 门店管理层角色 +
 * 至少有一项可用权限（权限为空的账号没有可用页签，尽早失败给可读原因）。
 * 真正的数据范围仍由后端用 resolveStoreScope/assertStoreInScope 强制，这里只是"尽早失败"，
 * 不作为安全边界的唯一一道。
 */
import { ROLE_CODES, type PermissionCode, type RoleCode } from "@restaurant/shared";

export interface ManagerWindowIdentity {
  storeId: string | null;
  roles: readonly RoleCode[];
  permissions: readonly PermissionCode[];
}

/** 工作台形态：店长/经理 → 店长工作台；厨师长/副厨师长 → 厨师长工作台 */
export type WorkbenchKind = "manager" | "chef";

export const WORKBENCH_TITLES: Record<WorkbenchKind, string> = {
  manager: "店长工作台",
  chef: "厨师长工作台",
};

/** 由服务端下发的最终角色集判定工作台形态（店长优先：店长继承全部门店角色） */
export function resolveWorkbenchKind(roles: readonly RoleCode[]): WorkbenchKind | null {
  if (roles.includes(ROLE_CODES.STORE_MANAGER) || roles.includes(ROLE_CODES.MANAGER)) {
    return "manager";
  }
  if (roles.includes(ROLE_CODES.HEAD_CHEF) || roles.includes(ROLE_CODES.DEPUTY_HEAD_CHEF)) {
    return "chef";
  }
  return null;
}

export type ManagerWindowGate =
  | { ok: true; storeId: string; workbench: WorkbenchKind }
  | { ok: false; reason: string };

export function checkManagerWindowAccess(
  token: string | null,
  identity: ManagerWindowIdentity | null,
): ManagerWindowGate {
  if (!token) return { ok: false, reason: "尚未登录，请先在收银台用工号登录" };
  if (!identity) return { ok: false, reason: "身份信息未就绪，请重新登录后再打开" };
  if (!identity.storeId) return { ok: false, reason: "当前账号未绑定门店，不能打开本店工作台" };
  const workbench = resolveWorkbenchKind(identity.roles);
  if (!workbench) {
    return { ok: false, reason: "仅店长、经理、厨师长（含副厨师长）可打开本店工作台" };
  }
  if (identity.permissions.length === 0) {
    return { ok: false, reason: "当前账号无工作台可用权限，请联系总部开通" };
  }
  return { ok: true, storeId: identity.storeId, workbench };
}
