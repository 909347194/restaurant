/** auth controller：解析入参、调 service、读写 refresh token Cookie、组织响应。 */
import type { Request, Response } from "express";
import {
  changePasswordSchema,
  loginSchema,
  type AccessTokenPayload,
  type LoginResult,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import {
  clearRefreshTokenCookie,
  readRefreshTokenCookie,
  setRefreshTokenCookie,
} from "../../core/auth/refresh-token.cookie.js";
import { success } from "../../core/response/index.js";
import {
  changePassword,
  login,
  logout,
  me,
  refresh,
} from "./auth.service.js";

function currentEmployeeId(): string {
  const { userId } = getContext();
  if (!userId) throw new Error("缺少登录上下文：该路由必须挂在 authenticate 之后");
  return userId;
}

export async function loginHandler(req: Request, res: Response): Promise<void> {
  const input = loginSchema.parse(req.body);
  const { refreshToken, ...payload } = await login(input);
  setRefreshTokenCookie(res, refreshToken);
  const body: LoginResult = payload;
  success(res, body);
}

export async function refreshHandler(req: Request, res: Response): Promise<void> {
  const result = await refresh(readRefreshTokenCookie(req));
  setRefreshTokenCookie(res, result.refreshToken);
  const body: AccessTokenPayload = { accessToken: result.accessToken };
  success(res, body);
}

export async function logoutHandler(req: Request, res: Response): Promise<void> {
  await logout(readRefreshTokenCookie(req));
  clearRefreshTokenCookie(res);
  success(res, null);
}

export async function meHandler(_req: Request, res: Response): Promise<void> {
  success(res, await me(currentEmployeeId()));
}

export async function changePasswordHandler(req: Request, res: Response): Promise<void> {
  const input = changePasswordSchema.parse(req.body);
  await changePassword(currentEmployeeId(), input);
  success(res, null);
}
