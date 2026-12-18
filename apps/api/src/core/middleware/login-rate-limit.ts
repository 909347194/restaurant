/**
 * 登录专用防爆破限流——与全局限流叠加。
 * 维度：IP + 工号（同一 IP 换工号爆破、或不同 IP 打同一工号都能覆盖）。
 * 生产阈值可用 LOGIN_RATE_LIMIT_MAX 配；测试环境放宽到极高，避免集成测试高频登录被挡。
 * 命中时按统一响应结构返回 429 + RATE_LIMITED 业务码，不泄漏"工号是否存在"。
 */
import rateLimit from "express-rate-limit";
import { ERROR_CODES } from "@restaurant/shared";
import { env } from "../config/env.js";
import { fail } from "../response/index.js";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = env.NODE_ENV === "test" ? 100_000 : env.LOGIN_RATE_LIMIT_MAX;

export const loginRateLimiter = rateLimit({
  windowMs: WINDOW_MS,
  limit: MAX_ATTEMPTS,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  // IP + 工号：body 已由 express.json 解析（本中间件挂在路由级，body 解析之后）
  keyGenerator: (req) => {
    const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const employeeNo =
      req.body && typeof req.body === "object" && typeof req.body.employeeNo === "string"
        ? req.body.employeeNo
        : "*";
    return `login:${ip}:${employeeNo}`;
  },
  handler: (_req, res, _next, options) => {
    res.setHeader("Retry-After", String(Math.ceil(options.windowMs / 1000)));
    fail(res, ERROR_CODES.RATE_LIMITED, "登录尝试过于频繁，请稍后再试", 429);
  },
  skip: () => env.NODE_ENV === "test",
});
