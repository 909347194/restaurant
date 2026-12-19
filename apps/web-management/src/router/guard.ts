/**
 * 全局导航守卫：登录态 + 角色校验。
 * - 未登录 → /login?redirect=原目标页（登录后回跳）
 * - 已登录但无 meta.roles 所需角色 → /403
 */
import type { Pinia } from 'pinia'
import type { Router } from 'vue-router'
import { isTransientError } from '@/api/http'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { reportApiError } from '@/shared/feedback/api-error'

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

    // 首屏/刷新后内存无 access token：静默续期（Cookie）+ 拉身份；失败视为未登录
    if (!auth.isAuthenticated || !auth.user) {
      try {
        await auth.ensureSession()
      } catch (err) {
        // 区分「瞬时故障」与「会话真失效」：断网/限流/5xx 不是登录过期，给出准确提示
        if (isTransientError(err)) {
          reportApiError(err instanceof Error ? err.message : '网络异常，请稍后重试')
        }
        return { name: 'login', query: { redirect: to.fullPath } }
      }
    }

    // 首次登录 / 被重置密码：强制先去改密（带上原目标页，改密成功后回跳）
    if (auth.user?.mustChangePassword && to.name !== 'change-password') {
      return { name: 'change-password', query: { redirect: to.fullPath } }
    }

    // 功能权限码优先（与后端 requirePermission 同源）；无权限码的页面退回角色判定（纯前端可见性）
    if (to.meta.permissions && !auth.hasPermission(to.meta.permissions)) {
      return { name: 'forbidden' }
    }
    if (to.meta.roles && !auth.hasAnyRole(to.meta.roles)) {
      return { name: 'forbidden' }
    }

    return true
  })
}
