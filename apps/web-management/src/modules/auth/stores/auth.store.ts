/**
 * 登录身份（客户端状态，Pinia）：
 * 只保存当前登录人与会话恢复逻辑；接口数据放 TanStack Query，不进这里。
 *
 * 会话模型：
 * - access token 仅内存（session），刷新页面即丢；
 * - 首屏/刷新后由 ensureSession() 调 /auth/refresh（Cookie 续期）拿到新 access token，再拉 /auth/me。
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { AuthUser, ChangePasswordInput, LoginInput, RoleCode } from '@restaurant/shared'
import { refreshSession } from '@/api/http'
import { session } from '@/api/session'
import { authApi } from '../api/auth.api'

export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null)
  const isAuthenticated = computed(() => session.isAuthenticated.value)

  async function login(payload: LoginInput): Promise<void> {
    const result = await authApi.login(payload)
    session.setAccessToken(result.accessToken)
    user.value = result.user
  }

  /**
   * 会话恢复（幂等）：
   * 1. 内存无 access token → 静默续期（Cookie 中的 refresh token 换新）；
   * 2. 内存无用户身份 → 拉 /auth/me。
   * 抛错表示未登录/会话失效，由路由守卫接住跳登录页。
   */
  async function ensureSession(): Promise<AuthUser | null> {
    if (!session.isAuthenticated.value) {
      await refreshSession()
    }
    if (!user.value) {
      user.value = await authApi.me()
    }
    return user.value
  }

  /** 权限判定：有任一匹配角色即通过（角色权限取并集） */
  function hasAnyRole(roles?: readonly RoleCode[]): boolean {
    if (!roles || roles.length === 0) return true
    const owned = user.value?.roles ?? []
    return roles.some((r) => owned.includes(r))
  }

  async function logout(): Promise<void> {
    try {
      await authApi.logout()
    } finally {
      session.clear()
      user.value = null
    }
  }

  /** 本人改密成功后同步身份标记（不再强制跳改密页） */
  async function changePassword(input: ChangePasswordInput): Promise<void> {
    await authApi.changePassword(input)
    if (user.value) user.value = { ...user.value, mustChangePassword: false }
  }

  return { user, isAuthenticated, login, ensureSession, hasAnyRole, logout, changePassword }
})
