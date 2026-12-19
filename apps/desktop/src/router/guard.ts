/**
 * 全局导航守卫：登录态 + 角色校验 + 强制改密。
 * - 未登录 → /login?redirect=原目标页
 * - 已登录但无 meta.roles → /403
 * - 首页按角色分流：门店管理层进经营概况，STAFF 直接进桌台（不看经营数字）
 */
import type { Pinia } from "pinia";
import type { Router } from "vue-router";
import { POS_ACCESS } from "@restaurant/shared";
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
      return auth.hasAnyRole(POS_ACCESS.dashboard) ? { name: "dashboard" } : { name: "tables" };
    }

    if (to.meta.roles && !auth.hasAnyRole(to.meta.roles)) {
      return { name: "forbidden" };
    }

    return true;
  });
}
