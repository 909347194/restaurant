/**
 * 登录防爆破限流：IP + 工号双维度、429 统一信封、同工号不同 IP 独立计数。
 * 使用 MemoryStore 注入，避免单测依赖 Redis；生产中间件默认 Redis 共享存储。
 */
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { MemoryStore } from "express-rate-limit";
import { ERROR_CODES } from "@restaurant/shared";
import { createLoginRateLimiter } from "../src/core/middleware/login-rate-limit.js";
import { success } from "../src/core/response/index.js";

function buildApp(max = 2): express.Express {
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.post(
    "/login",
    createLoginRateLimiter({ max, windowMs: 60_000, store: new MemoryStore() }),
    (_req, res) => success(res, { ok: true }),
  );
  return app;
}

describe("登录防爆破限流", () => {
  it("同一 IP + 工号超过阈值返回 429/42900 并带 Retry-After；换工号或换 IP 独立计数", async () => {
    const app = buildApp(2);
    const send = (ip: string, employeeNo: string) =>
      request(app)
        .post("/login")
        .set("X-Forwarded-For", ip)
        .send({ employeeNo, password: "x" });

    expect((await send("1.1.1.1", "10001")).status).toBe(200);
    expect((await send("1.1.1.1", "10001")).status).toBe(200);
    const blocked = await send("1.1.1.1", "10001");
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);

    // 换工号不受影响
    expect((await send("1.1.1.1", "10002")).status).toBe(200);
    // 同工号换 IP 独立计数
    expect((await send("2.2.2.2", "10001")).status).toBe(200);
  });
});
