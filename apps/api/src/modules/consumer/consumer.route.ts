/**
 * consumer route：顾客扫码点单公开入口（/api/v1/consumer）。
 * - POST /qr/resolve、GET /stores*：公开 + 按 IP 限流（桌码验签与门店配置在 service 校验）；
 * - POST /auth/login、POST /auth/logout：公开（登录限流）+ 可选携带会话令牌做会话内绑定/解绑；
 * - GET /me、GET /me/orders：会员账号令牌鉴权（CUSTOMER_MEMBER_JWT_SECRET + typ=member）；
 * - 其余全部挂 authenticateGuest（GUEST_JWT_SECRET + typ=guest，只操作令牌绑定的本桌会话）；
 * - 必须先把会员/公开路由注册在 authenticateGuest 之前，避免 /me 被游客中间件误拦；
 * - 员工接口不受影响；禁止在顾客路由复用员工鉴权/数据范围逻辑。
 */
import { createHash } from "node:crypto";
import { Router, type Request } from "express";
import rateLimit from "express-rate-limit";
import { ERROR_CODES } from "@restaurant/shared";
import { env } from "../../core/config/env.js";
import { fail } from "../../core/response/index.js";
import { authenticateGuest, authenticateMember } from "./consumer.auth.js";
import { guestChatConsumerRouter } from "../guest-chat/guest-chat.index.js";
import {
  getConsumerMeHandler,
  listConsumerMemberOrdersHandler,
  loginConsumerHandler,
  logoutConsumerHandler,
  addConsumerCartItemHandler,
  clearConsumerCartHandler,
  getConsumerCartHandler,
  getConsumerMenuHandler,
  getConsumerSessionHandler,
  getConsumerStoreHandler,
  listConsumerStoresHandler,
  removeConsumerCartItemHandler,
  callConsumerStaffHandler,
  exchangeConsumerEntryTicketHandler,
  resolveConsumerQrHandler,
  submitConsumerOrderHandler,
  trackConsumerEventsHandler,
  updateConsumerPartySizeHandler,
  updateConsumerCartItemHandler,
} from "./consumer.controller.js";

export const consumerRouter: Router = Router();

/**
 * 限流键：优先按游客令牌（哈希后取前缀，避免明文令牌进入内存键），无令牌再回退 IP。
 * 餐厅 WiFi 下多桌顾客共用公网 IP，仅按 IP 限流会让正常多桌点单/埋点互相挤占。
 */
function consumerRateLimitKey(prefix: string, req: Request): string {
  const authorization = req.headers.authorization ?? "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : "";
  if (token) {
    const digest = createHash("sha256").update(token).digest("hex").slice(0, 16);
    return `${prefix}:token:${digest}`;
  }
  return `${prefix}:ip:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`;
}

/** 公开扫码解析限流：防止刷接口探测桌码/门店；测试环境跳过 */
const qrResolveRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => `consumer-qr:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`,
  handler: (_req, res, _next, options) => {
    res.setHeader("Retry-After", String(Math.ceil(options.windowMs / 1000)));
    fail(res, ERROR_CODES.RATE_LIMITED, "操作过于频繁，请稍后再试", 429);
  },
  skip: () => env.NODE_ENV === "test",
});

/** 呼叫服务员限流：单个游客令牌每分钟最多 10 次（另有同会话 30 秒去重，无令牌回退 IP）；测试环境跳过 */
const callStaffRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => consumerRateLimitKey("consumer-call-staff", req),
  handler: (_req, res, _next, options) => {
    res.setHeader("Retry-After", String(Math.ceil(options.windowMs / 1000)));
    fail(res, ERROR_CODES.RATE_LIMITED, "操作过于频繁，请稍后再试", 429);
  },
  skip: () => env.NODE_ENV === "test",
});

/** 埋点事件限流：携带游客令牌按令牌每分钟最多 120 次批量上报，公开无令牌按 IP；测试环境跳过 */
const analyticsRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => consumerRateLimitKey("consumer-events", req),
  handler: (_req, res, _next, options) => {
    res.setHeader("Retry-After", String(Math.ceil(options.windowMs / 1000)));
    fail(res, ERROR_CODES.RATE_LIMITED, "操作过于频繁，请稍后再试", 429);
  },
  skip: () => env.NODE_ENV === "test",
});

/** 登录接口限流：防刷 code2session / 撞库；测试环境跳过 */
const loginRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => `consumer-auth:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`,
  handler: (_req, res, _next, options) => {
    res.setHeader("Retry-After", String(Math.ceil(options.windowMs / 1000)));
    fail(res, ERROR_CODES.RATE_LIMITED, "操作过于频繁，请稍后再试", 429);
  },
  skip: () => env.NODE_ENV === "test",
});

consumerRouter.post("/qr/resolve", qrResolveRateLimiter, resolveConsumerQrHandler);
// 员工换票兑换：公开 + 限流（防暴力试 ticket），必须在 authenticateGuest 之前
consumerRouter.post("/entry/exchange", qrResolveRateLimiter, exchangeConsumerEntryTicketHandler);
consumerRouter.get("/stores", qrResolveRateLimiter, listConsumerStoresHandler);
consumerRouter.get("/stores/:storeId", qrResolveRateLimiter, getConsumerStoreHandler);
consumerRouter.post("/events", analyticsRateLimiter, trackConsumerEventsHandler);
consumerRouter.post("/auth/login", loginRateLimiter, loginConsumerHandler);
consumerRouter.post("/auth/logout", loginRateLimiter, logoutConsumerHandler);

// 会员账号令牌路由（必须先于 authenticateGuest 注册）
consumerRouter.get("/me", authenticateMember, getConsumerMeHandler);
consumerRouter.get("/me/orders", authenticateMember, listConsumerMemberOrdersHandler);

consumerRouter.use(authenticateGuest);

// 顾客桌台聊天（仅游客令牌绑定本桌；路由内再按 sessionId 限流）
consumerRouter.use("/chat", guestChatConsumerRouter);

consumerRouter.get("/session", getConsumerSessionHandler);
consumerRouter.patch("/session/party-size", updateConsumerPartySizeHandler);
consumerRouter.post("/call-staff", callStaffRateLimiter, callConsumerStaffHandler);
consumerRouter.get("/menu", getConsumerMenuHandler);

consumerRouter.get("/cart", getConsumerCartHandler);
consumerRouter.post("/cart/items", addConsumerCartItemHandler);
consumerRouter.patch("/cart/items/:id", updateConsumerCartItemHandler);
consumerRouter.delete("/cart/items/:id", removeConsumerCartItemHandler);
consumerRouter.delete("/cart", clearConsumerCartHandler);

consumerRouter.post("/orders", submitConsumerOrderHandler);
