import {
  LOGIN_CLIENT,
  type AuthUser,
  type ChangePasswordInput,
  type LoginInput,
  type LoginResult,
} from "@restaurant/shared";
import { http } from "@/api/http";

/** 鉴权接口（契约类型来自 @restaurant/shared，前后端同一份） */
export const authApi = {
  /**
   * 桌面端登录一律声明 client=desktop-cashier：服务端把该会话家族记为桌面端来源，
   * 其登录 / 刷新签发的 access token 带 `src: "desktop-workbench"` 声明（门店菜品写接口硬拦用）。
   * 收银台主窗口、店长工作台、后厨屏共用同一登录会话，来源标记一致。
   */
  login: (payload: LoginInput) =>
    // 无论调用方是否省略 client，桌面端都以 desktop-cashier 上报（含解锁时的重新登录）
    http.post<LoginResult>("/auth/login", { ...payload, client: LOGIN_CLIENT.DESKTOP_CASHIER }),
  logout: () => http.post<null>("/auth/logout"),
  me: () => http.get<AuthUser>("/auth/me"),
  changePassword: (input: ChangePasswordInput) => http.post<null>("/auth/change-password", input),
};