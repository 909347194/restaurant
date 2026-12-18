import { http } from './request'

export interface AuthUser {
  id: string
  name: string
}

export interface LoginResult {
  user: AuthUser
}

/** 登录成功后 token 由后端 Set-Cookie 下发（HttpOnly），前端不自管 token。 */
export const authApi = {
  login: (username: string, password: string) =>
    http.post<LoginResult>('/v1/auth/login', { username, password }),
  logout: () => http.post<null>('/v1/auth/logout'),
  me: () => http.get<AuthUser>('/v1/auth/me'),
}
