import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { checkReadiness } from "../src/core/health/readiness.js";

describe("/health/ready 就绪探针", () => {
  it("PostgreSQL 探活成功 → ready + db up", async () => {
    const result = await checkReadiness(() => Promise.resolve({ rows: [{ "?column?": 1 }] }));
    expect(result).toEqual({ ready: true, checks: { db: "up" } });
  });

  it("依赖报错 → not ready + db down（不向上抛）", async () => {
    const result = await checkReadiness(() => Promise.reject(new Error("connect ECONNREFUSED")));
    expect(result).toEqual({ ready: false, checks: { db: "down" } });
  });

  it("依赖超时 → 在超时上限内返回 not ready（探针不挂住）", async () => {
    const startedAt = Date.now();
    const result = await checkReadiness(
      () => new Promise((resolve) => setTimeout(resolve, 200)),
      undefined,
      20,
    );
    expect(result.ready).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(150);
  });

  it("路由：测试库与 Redis 可用时返回 200 { code: 0, data: { ready: true } }，且不经鉴权", async () => {
    const app = createApp();
    const res = await request(app).get("/health/ready");
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data).toEqual({ ready: true, checks: { db: "up", redis: "up" } });
  });
});
