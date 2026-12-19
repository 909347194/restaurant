import type { AuthUser, ChangePasswordInput, LoginInput, LoginResult } from "@restaurant/shared";
import { http } from "@/api/http";

/** 鉴权接口（契约类型来自 @restaurant/shared，前后端同一份） */
export const authApi = {
  login: (payload: LoginInput) => http.post<LoginResult>("/auth/login", payload),
  logout: () => http.post<null>("/auth/logout"),
  me: () => http.get<AuthUser>("/auth/me"),
  changePassword: (input: ChangePasswordInput) => http.post<null>("/auth/change-password", input),
};
