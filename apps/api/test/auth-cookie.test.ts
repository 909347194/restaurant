/**
 * 鉴权 Cookie 封装与统一响应契约测试：
 * 钉住 refresh token Cookie 的安全属性与响应信封结构，防止后续改动破约定。
 */
import cookieParser from "cookie-parser";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "@restaurant/shared";
import {
  REFRESH_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE_PATH,
  clearRefreshTokenCookie,
  readRefreshTokenCookie,
  setRefreshTokenCookie,
} from "../src/core/auth/refresh-token.cookie.js";
import { fail, success } from "../src/core/response/index.js";

function buildApp() {
  const app = express();
  app.use(cookieParser());
  app.post("/login", (_req, res) => {
    setRefreshTokenCookie(res, "refresh-token-value");
    success(res, { accessToken: "access-token-value" });
  });
  app.post("/refresh", (req, res) => {
    const token = readRefreshTokenCookie(req);
    if (!token) {
      fail(res, ERROR_CODES.REFRESH_TOKEN_INVALID, "刷新令牌无效", 401);
      return;
    }
    success(res, { hasCookie: true });
  });
  app.post("/logout", (_req, res) => {
    clearRefreshTokenCookie(res);
    success(res, null);
  });
  return app;
}

describe("refresh token HttpOnly Cookie 契约", () => {
  it("登录响应：只给 access token，refresh token 走 HttpOnly Cookie 且限定 auth 路径", async () => {
    const res = await request(buildApp()).post("/login");
    expect(res.body).toEqual({ code: 0, data: { accessToken: "access-token-value" }, message: "" });
    // 响应体绝不出现 refresh token
    expect(JSON.stringify(res.body)).not.toContain("refresh-token-value");

    const setCookie = res.headers["set-cookie"]?.[0] ?? "";
    expect(setCookie).toContain(`${REFRESH_TOKEN_COOKIE}=refresh-token-value`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain(`Path=${REFRESH_TOKEN_COOKIE_PATH}`);
    expect(setCookie).toContain("SameSite=Lax");
  });

  it("刷新接口能从 Cookie 读到 refresh token", async () => {
    const app = buildApp();
    const login = await request(app).post("/login");
    const cookie = login.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
    const res = await request(app).post("/refresh").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ hasCookie: true });
  });

  it("无 Cookie 时走统一失败结构：data 为空、message 承载可读错误", async () => {
    const res = await request(buildApp()).post("/refresh");
    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      code: ERROR_CODES.REFRESH_TOKEN_INVALID,
      data: null,
      message: "刷新令牌无效",
    });
  });

  it("登出清除 Cookie（属性与下发一致，否则浏览器不覆盖）", async () => {
    const res = await request(buildApp()).post("/logout");
    const setCookie = res.headers["set-cookie"]?.[0] ?? "";
    expect(setCookie).toContain(`${REFRESH_TOKEN_COOKIE}=;`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain(`Path=${REFRESH_TOKEN_COOKIE_PATH}`);
  });
});
