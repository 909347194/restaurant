/**
 * 全局导航守卫：登录态 + 功能权限校验 + 强制改密。
 * - 未登录 → /login?redirect=原目标页
 * - 已登录但无 meta.permissions（功能权限码）→ /403；无权限码的页面退回 meta.roles 职能线判定
 * - 首页按权限码分流：有经营概况权限的进经营概况，否则直接进桌台（STAFF 不看经营数字）
 * 权限码与后端 requirePermission 同源，配置变更后刷新身份即与接口准入一致。
 */
import type { Pinia } from "pinia";
import type { Router } from "vue-router";
import { POS_ACCESS_PERMISSION } from "@restaurant/shared";
import { useAuthStore } from "@/modules/auth/stores/auth.store";

export function setupRouterGuard(router: Router, pinia: Pinia): void {
  router.beforeEach(async (to) => {
    const auth = useAuthStore(pinia);

    if (to.meta.requiresAuth === false) {
      if (to.name === "login" && auth.isAuthenticated && auth.user) {
        const redirect = typeof to.query.redirect === "string" ? to.query.redirect : "";
        return redirect || { name: "home" };
      }
      return true;
    }

    if (!auth.isAuthenticated || !auth.user) {
      try {
        await auth.ensureSession();
      } catch {
        return { name: "login", query: { redirect: to.fullPath } };
      }
    }

    if (auth.user?.mustChangePassword && to.name !== "change-password") {
      return { name: "change-password" };
    }

    if (to.name === "home") {
      return auth.hasPermission(POS_ACCESS_PERMISSION.dashboard)
        ? { name: "dashboard" }
        : { name: "tables" };
    }

    // 功能权限码优先（与后端 requirePermission 同源）；无权限码的页面退回职能线角色判定
    if (to.meta.permissions && !auth.hasPermission(to.meta.permissions)) {
      return { name: "forbidden" };
    }
    if (to.meta.roles && !auth.hasAnyRole(to.meta.roles)) {
      return { name: "forbidden" };
    }

    return true;
  });
}
