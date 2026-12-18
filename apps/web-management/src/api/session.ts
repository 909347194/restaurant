import { computed, readonly, ref } from 'vue'

/**
 * 会话令牌（仅内存，不落任何持久化存储）：
 * - access token：只放内存，页面刷新即丢；由启动时 `/auth/refresh` 静默续期拿回；
 * - refresh token：后端通过 HttpOnly Cookie 下发，JS 不可读、不存储、不拼接，
 *   浏览器只在请求 `/api/{version}/auth` 时自动携带（withCredentials）。
 */
const accessToken = ref<string | null>(null)

export const session = {
  /** 当前 access token（只读） */
  accessToken: readonly(accessToken),
  /** 是否持有有效 access token（响应式） */
  isAuthenticated: computed(() => accessToken.value !== null),
  setAccessToken(token: string): void {
    accessToken.value = token
  },
  clear(): void {
    accessToken.value = null
  },
}
