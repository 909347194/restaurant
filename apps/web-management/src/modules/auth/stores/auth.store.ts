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
import type { AuthUser, ChangePasswordInput, LoginInput, PermissionCode, RoleCode } from '@restaurant/shared'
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

  /** 权限判定：有任一匹配角色即通过（角色权限取并集）。用于纯前端可见性门槛（PAGE_VISIBILITY）。 */
  function hasAnyRole(roles?: readonly RoleCode[]): boolean {
    if (!roles || roles.length === 0) return true
    const owned = user.value?.roles ?? []
    return roles.some((r) => owned.includes(r))
  }

  /**
   * 功能权限判定：查服务端下发的有效权限集（O(1) Set 命中语义）。
   * 路由 meta.permissions 用它判定，与后端 requirePermission 同源——
   * 配置改权限后，刷新菜单即与接口准入一致，杜绝"菜单看得见、接口 403"。
   */
  function hasPermission(permission?: PermissionCode): boolean {
    if (!permission) return true
    const owned = user.value?.permissions ?? []
    return owned.includes(permission)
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

  return { user, isAuthenticated, login, ensureSession, hasAnyRole, hasPermission, logout, changePassword }
})
