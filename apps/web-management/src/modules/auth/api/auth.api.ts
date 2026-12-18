import type { AuthUser, ChangePasswordInput, LoginInput, LoginResult } from '@restaurant/shared'
import { http } from '@/api/http'

/**
 * 鉴权接口（契约类型来自 @restaurant/shared，前后端同一份）。
 * - 登录：响应体只返回 access token + 用户；refresh token 由后端经 HttpOnly Cookie 下发；
 * - 刷新：见 `@/api/http` 的 `refreshSession()`（Cookie 自动携带，前端无感）；
 * - /auth/me 经业务请求实例自动注入 Bearer。
 */
export const authApi = {
  login: (payload: LoginInput) => http.post<LoginResult>('/auth/login', payload),
  logout: () => http.post<null>('/auth/logout'),
  me: () => http.get<AuthUser>('/auth/me'),
  changePassword: (input: ChangePasswordInput) => http.post<null>('/auth/change-password', input),
}
