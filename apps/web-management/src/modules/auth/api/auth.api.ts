import type { RoleCode } from '@restaurant/shared'
import { http } from '@/api/http'

export interface AuthUser {
  id: string
  name: string
  roles: RoleCode[]
}

export interface LoginPayload {
  username: string
  password: string
}

export interface LoginResult {
  accessToken: string
  refreshToken: string
  user: AuthUser
}

export const authApi = {
  login: (payload: LoginPayload) => http.post<LoginResult>('/auth/login', payload),
  logout: () => http.post<null>('/auth/logout'),
  me: () => http.get<AuthUser>('/auth/me'),
}
