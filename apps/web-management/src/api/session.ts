/**
 * 会话令牌存取（纯函数模块，不依赖 Pinia，避免 http ↔ store 循环依赖）。
 * Pinia 的 auth store 负责业务语义（登录/登出/身份），这里只管持久化介质。
 */
const ACCESS_TOKEN_KEY = 'rm.access_token'
const REFRESH_TOKEN_KEY = 'rm.refresh_token'

function safeStorage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export const session = {
  getAccessToken(): string | null {
    return safeStorage()?.getItem(ACCESS_TOKEN_KEY) ?? null
  },
  getRefreshToken(): string | null {
    return safeStorage()?.getItem(REFRESH_TOKEN_KEY) ?? null
  },
  setTokens(tokens: { accessToken: string; refreshToken?: string }): void {
    const s = safeStorage()
    if (!s) return
    s.setItem(ACCESS_TOKEN_KEY, tokens.accessToken)
    if (tokens.refreshToken !== undefined) {
      s.setItem(REFRESH_TOKEN_KEY, tokens.refreshToken)
    }
  },
  clear(): void {
    const s = safeStorage()
    if (!s) return
    s.removeItem(ACCESS_TOKEN_KEY)
    s.removeItem(REFRESH_TOKEN_KEY)
  },
}
