import type { AuthUser, ChangePasswordInput, LoginInput, LoginResult } from "@restaurant/shared";
import { http } from "../http/client";

/**
 * 认证接口（对应后端 apps/api/src/modules/auth）。
 * 路径不带 /api/v1：版本前缀已在 env.apiBaseUrl 里，重复拼接会 404。
 */
const ENDPOINTS = {
  login: "/auth/login",
  me: "/auth/me",
  logout: "/auth/logout",
  changePassword: "/auth/change-password",
} as const;

export function loginRequest(input: LoginInput): Promise<LoginResult> {
  return http.post<LoginResult>(ENDPOINTS.login, input, { skipAuth: true, skipRefresh: true });
}

export function fetchMe(): Promise<AuthUser> {
  return http.get<AuthUser>(ENDPOINTS.me);
}

export function logoutRequest(): Promise<void> {
  return http.post<void>(ENDPOINTS.logout, undefined, { skipRefresh: true });
}

export function changePasswordRequest(input: ChangePasswordInput): Promise<void> {
  return http.post<void>(ENDPOINTS.changePassword, input);
}
