/**
 * 全局导航守卫：登录态 + 角色校验。
 * - 未登录 → /login?redirect=原目标页（登录后回跳）
 * - 已登录但无 meta.roles 所需角色 → /403
 */
import type { Pinia } from 'pinia'
import type { Router } from 'vue-router'
import { useAuthStore } from '@/modules/auth/stores/auth.store'

export function setupRouterGuard(router: Router, pinia: Pinia): void {
  router.beforeEach(async (to) => {
    const auth = useAuthStore(pinia)

    // 仅登录页等显式声明 requiresAuth: false 的路由放行
    if (to.meta.requiresAuth === false) {
      if (to.name === 'login' && auth.isAuthenticated) {
        const redirect = typeof to.query.redirect === 'string' ? to.query.redirect : '/'
        return redirect
      }
      return true
    }

    if (!auth.isAuthenticated) {
      return { name: 'login', query: { redirect: to.fullPath } }
    }

    // 刷新页面后内存无身份：拉一次 /auth/me（同时刷新权限上下文）
    if (!auth.user) {
      try {
        await auth.ensureUser()
      } catch {
        return { name: 'login', query: { redirect: to.fullPath } }
      }
    }

    if (to.meta.roles && !auth.hasAnyRole(to.meta.roles)) {
      return { name: 'forbidden' }
    }

    return true
  })
}
