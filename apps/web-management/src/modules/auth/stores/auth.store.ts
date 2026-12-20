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
import { queryClient } from '@/api/query-client'
import { session } from '@/api/session'
import { disconnectSocket } from '@/api/socket'
import { resetStoreContext } from '@/modules/store/store-context'
import { hasAnyPermission } from '@/router/access'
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
  function hasPermission(permission?: PermissionCode | readonly PermissionCode[]): boolean {
    return hasAnyPermission(user.value?.permissions, permission)
  }

  /**
   * 退出登录：服务端吊销 refresh token（Cookie）→ 本地兜底清理全部「登录人私有」状态：
   * 内存令牌、身份、KDS 实时连接、TanStack Query 缓存（含门店列表/菜品/订单等上一个账号的数据）、全局门店上下文。
   * 服务端调用失败（如断网）也必须走完本地清理，不能把上一个账号的缓存留给下一个人。
   */
  async function logout(): Promise<void> {
    try {
      await authApi.logout()
    } finally {
      disconnectSocket()
      queryClient.clear()
      resetStoreContext()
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
