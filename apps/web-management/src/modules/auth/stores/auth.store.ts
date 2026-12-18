/**
 * 登录身份（客户端状态，Pinia）：
 * 只保存当前登录人与令牌；接口数据放 TanStack Query，不进这里。
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { RoleCode } from '@restaurant/shared'
import { session } from '@/api/session'
import { authApi, type AuthUser, type LoginPayload } from '../api/auth.api'

export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null)
  const isAuthenticated = computed(() => Boolean(session.getAccessToken()))

  async function login(payload: LoginPayload): Promise<void> {
    const result = await authApi.login(payload)
    session.setTokens({ accessToken: result.accessToken, refreshToken: result.refreshToken })
    user.value = result.user
  }

  /** 登录态存在但内存里没身份时（刷新页面后）拉一次 /auth/me */
  async function ensureUser(): Promise<AuthUser | null> {
    if (user.value) return user.value
    if (!session.getAccessToken()) return null
    user.value = await authApi.me()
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

  return { user, isAuthenticated, login, ensureUser, hasAnyRole, logout }
})
