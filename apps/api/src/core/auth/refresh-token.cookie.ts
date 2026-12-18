/**
 * refresh token 的 HttpOnly Cookie 封装（安全约定）：
 * - httpOnly：JS 不可读，防 XSS 窃取；
 * - secure：生产环境仅 HTTPS 传输；
 * - sameSite=lax：跨站请求不携带，兼顾同站跳转；
 * - path 限定在 /api/{version}/auth：只在登录/刷新/登出接口被浏览器带上，最小暴露面；
 * - refresh token 只走 Cookie，绝不出现在响应体里（响应体只给 access token）。
 */
import type { Request, Response, CookieOptions } from "express";
import { API_VERSION } from "@restaurant/shared";
import { env } from "../config/env.js";

/** Cookie 名（前后端约定：前端不直接读写，只依赖浏览器自动携带） */
export const REFRESH_TOKEN_COOKIE = "rm_refresh_token";

/** 只随鉴权接口发送，避免每个业务请求都捎带 refresh token */
export const REFRESH_TOKEN_COOKIE_PATH = `/api/${API_VERSION}/auth`;

/** refresh token 有效期：14 天（滑动续期由 /auth/refresh 重新下发） */
export const REFRESH_TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000;

function baseCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "lax",
    path: REFRESH_TOKEN_COOKIE_PATH,
  };
}

/** 登录 / 刷新成功时下发 refresh token Cookie */
export function setRefreshTokenCookie(
  res: Response,
  refreshToken: string,
  maxAgeMs: number = REFRESH_TOKEN_TTL_MS,
): void {
  res.cookie(REFRESH_TOKEN_COOKIE, refreshToken, { ...baseCookieOptions(), maxAge: maxAgeMs });
}

/** 登出 / 刷新失败时清除 Cookie（属性需与下发时一致，否则浏览器不覆盖） */
export function clearRefreshTokenCookie(res: Response): void {
  res.clearCookie(REFRESH_TOKEN_COOKIE, baseCookieOptions());
}

/** 从已解析的 cookies 中取 refresh token（需先挂 cookie-parser） */
export function readRefreshTokenCookie(req: Request): string | null {
  const value: unknown = req.cookies?.[REFRESH_TOKEN_COOKIE];
  return typeof value === "string" && value.length > 0 ? value : null;
}
