import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/core/config/env.js";

describe("app 冒烟", () => {
  const app = createApp();

  it("liveness 探针不经鉴权可访问", async () => {
    const res = await request(app).get("/health/live");
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
  });

  it("trust proxy 按 TRUST_PROXY_HOPS 装配：限流不把代理 IP 当唯一客户端", () => {
    // 未配置时 req.ip 恒为 Nginx 地址，全局限流退化成整站共用一个桶
    expect(env.TRUST_PROXY_HOPS).toBeGreaterThan(0);
    expect(app.get("trust proxy")).toBe(env.TRUST_PROXY_HOPS);
  });

  it("404 返回统一结构 { code, data: null, message }", async () => {
    const res = await request(app).get("/no-such-path");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ code: 404, data: null, message: "接口不存在" });
  });

  it("参数校验失败：400，message 承载字段级错误、data 为空", async () => {
    const res = await request(app).post("/api/v1/auth/login").send({}); // 空体命中登录 Zod 校验
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(40001); // 业务码：参数校验失败；HTTP 状态码仍为 400
    expect(res.body.data).toBeNull();
    expect(typeof res.body.message).toBe("string");
    expect(res.body.message.length).toBeGreaterThan(0);
  });
});
