/**
 * 登录专用防爆破限流——与全局限流叠加。
 * - 维度：IP + 工号（同一 IP 换工号爆破、或不同 IP 打同一工号都能覆盖），工号只存摘要不进 Redis 明文键；
 * - 存储：Redis 共享计数，多实例一致；Redis 故障时放行，避免登录入口被限流存储拖垮；
 * - 阈值：LOGIN_RATE_LIMIT_MAX 可配（默认 10 次 / 15 分钟）；
 * - 开关：LOGIN_RATE_LIMIT_ENABLED 可显式关闭（压测/本地测试），不再按 NODE_ENV 硬跳过。
 */
import { createHash } from "node:crypto";
import rateLimit, { type Store } from "express-rate-limit";
import { ERROR_CODES } from "@restaurant/shared";
import { env } from "../config/env.js";
import { fail } from "../response/index.js";
import { createRedisRateLimitStore } from "./rate-limit.js";

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;

export interface LoginRateLimiterOptions {
  windowMs?: number;
  max?: number;
  /** 测试可注入 MemoryStore；默认使用 Redis 共享存储 */
  store?: Store;
  prefix?: string;
}

export function createLoginRateLimiter(options: LoginRateLimiterOptions = {}) {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const max = options.max ?? env.LOGIN_RATE_LIMIT_MAX;
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    store: options.store ?? createRedisRateLimitStore(options.prefix ?? "auth-login"),
    passOnStoreError: true,
    // IP + 工号：body 已由 express.json 解析（本中间件挂在路由级，body 解析之后）
    keyGenerator: (req) => {
      const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
      const rawEmployeeNo =
        req.body && typeof req.body === "object" && typeof req.body.employeeNo === "string"
          ? req.body.employeeNo.trim().toLowerCase()
          : "*";
      const employeeDigest = createHash("sha256").update(rawEmployeeNo).digest("hex").slice(0, 16);
      return `login:${ip}:${employeeDigest}`;
    },
    handler: (_req, res, _next, opts) => {
      res.setHeader("Retry-After", String(Math.ceil(opts.windowMs / 1000)));
      fail(res, ERROR_CODES.RATE_LIMITED, "登录尝试过于频繁，请稍后再试", 429);
    },
    skip: () => !env.LOGIN_RATE_LIMIT_ENABLED,
  });
}

export const loginRateLimiter = createLoginRateLimiter();
