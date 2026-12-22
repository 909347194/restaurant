/**
 * 门店菜品经营写入口的来源硬拦（配合权限码门槛，不替代权限码）。
 *
 * 背景：权限码（menu:store:write / menu:price:write）默认同时授给门店管理层——收银台桌面端
 * （POS / 店长工作台）用同一套接口，不能收窄权限码。web 与桌面端共用同一权限码时，后端靠
 * access token 的来源标记分流：
 * - 超管（总部菜品管理员）在 web 可写；
 * - 其他角色必须持桌面端设备凭证（登录 client=desktop-cashier 的会话家族签发的
 *   `src: "desktop-workbench"` 令牌）；
 * - web 登录令牌（不带 src）一律 403。
 */
import { ERROR_CODES, ROLE_CODES, WRITE_SOURCE, type WriteSource } from "@restaurant/shared";
import { getContext } from "../context/als.js";
import { BusinessError } from "../errors/business.error.js";
import { ACCESS_TOKEN_SOURCE } from "./jwt.js";

/** 门店菜品写接口对 web 令牌的统一拒绝文案（与 web 页顶部只读提示口径一致） */
export const STORE_MENU_WRITE_SOURCE_DENIED_MESSAGE =
  "门店层菜品维护请在收银台桌面端「店长工作台 · 本店菜品」操作，网页端只读";

/** 当前请求是否来自桌面端设备凭证（desktop-cashier 登录会话家族签发的 access token） */
export function isDesktopDeviceCredential(): boolean {
  return getContext().tokenSource === ACCESS_TOKEN_SOURCE.DESKTOP_WORKBENCH;
}

/** 门店菜品写来源放行：超管角色（总部菜品管理员）∨ 桌面端设备凭证 */
export function canWriteStoreMenuBySource(): boolean {
  const ctx = getContext();
  if (ctx.roles?.includes(ROLE_CODES.SUPER_ADMIN)) return true;
  return isDesktopDeviceCredential();
}

/** service 内来源断言（route 已挂 requireStoreMenuWrite 时是二次兜底，防路由漏挂） */
export function assertStoreMenuWriteSource(): void {
  if (!canWriteStoreMenuBySource()) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, STORE_MENU_WRITE_SOURCE_DENIED_MESSAGE, 403);
  }
}

/**
 * 当前写操作的来源端（审计落库用）：只认服务端上下文，不接受任何客户端入参。
 * - 员工会话：desktop-workbench / mobile-app 令牌按 src 归类，其余（网页管理端登录）记 web；
 * - 非员工会话（顾客自助/代客游客、定时任务、无请求上下文的后台流转）记 system。
 */
export function currentWriteSource(): WriteSource {
  const ctx = getContext();
  if (ctx.identityType !== "employee") return WRITE_SOURCE.SYSTEM;
  if (ctx.tokenSource === ACCESS_TOKEN_SOURCE.DESKTOP_WORKBENCH) return WRITE_SOURCE.DESKTOP_WORKBENCH;
  if (ctx.tokenSource === ACCESS_TOKEN_SOURCE.MOBILE_APP) return WRITE_SOURCE.MOBILE_APP;
  return WRITE_SOURCE.WEB;
}
