/**
 * 按路由名判断「当前登录人能否进入该页」——与路由守卫、侧边菜单、快捷入口同一套判定
 * （router/access.ts 的 canAccessRoute），数据来自路由表本身，不另维护白名单。
 *
 * 用法：工作台快捷入口 `shortcuts.filter((s) => canVisit(s.name))`，
 * 这样快捷入口不会出现「点进去 403」的死链，也不会漏掉账号例外授予的页面。
 */
import type { RouteMeta, RouteRecordRaw } from "vue-router";
import { useAuthStore } from "@/modules/auth/stores/auth.store";
import { canAccessRoute } from "./access";
import { routes } from "./routes";

/**
 * 递归收集「路由名 → 合并后的 meta」（含 /kds 这类顶层路由的子路由）。
 * 合并规则与 vue-router 的 to.meta 一致：父级 meta 向下继承，子级同名字段覆盖父级——
 * 例如 /kds 的角色门槛声明在父路由上，子路由 kds 必须继承到才不会被判成「人人可进」。
 */
export function buildRouteMetaIndex(
  list: readonly RouteRecordRaw[],
  into: Map<string, RouteMeta> = new Map(),
  inherited: RouteMeta = {},
): Map<string, RouteMeta> {
  for (const r of list) {
    const merged: RouteMeta = { ...inherited, ...(r.meta ?? {}) };
    if (r.name) into.set(String(r.name), merged);
    if ("children" in r && r.children) buildRouteMetaIndex(r.children, into, merged);
  }
  return into;
}

const metaByName = buildRouteMetaIndex(routes);

export function useCanVisit(): (name: string) => boolean {
  const authStore = useAuthStore();
  return (name: string) => {
    const meta = metaByName.get(name);
    // 路由表里不存在的名字视为不可访问（不把拼写错误当成「无门槛」放出去）
    if (!meta) return false;
    return canAccessRoute(meta, authStore);
  };
}
