/**
 * guest-chat 路由：
 * - 顾客端 `guestChatConsumerRouter` 挂 `/api/v1/consumer/chat`（外层 consumerRouter 已挂 authenticateGuest）；
 * - 员工端 `guestChatStaffRouter` 挂 `/api/v1/chat/guest`（员工鉴权 + 已改初始密码，service 内校验本店在职）。
 * 图片上传由 service 用 busboy 直接流式解析 multipart（不再经 express.raw 整包缓冲）。
 */
import { createHash } from "node:crypto";
import { Router, type Request } from "express";
import rateLimit from "express-rate-limit";
import { ERROR_CODES } from "@restaurant/shared";
import { env } from "../../core/config/env.js";
import { getContext } from "../../core/context/als.js";
import { createRedisRateLimitStore } from "../../core/middleware/rate-limit.js";
import { fail } from "../../core/response/index.js";
import { authenticate, requirePasswordChanged } from "../auth/auth.middleware.js";
import {
  getGuestChatOverviewHandler,
  getGuestChatStateHandler,
  listGuestChatMessagesForStaffHandler,
  listGuestChatMessagesHandler,
  markGuestChatReadHandler,
  readGuestChatMediaHandler,
  readGuestChatStaffMediaHandler,
  sendGuestChatMessageHandler,
  sendGuestChatStaffMessageHandler,
  uploadGuestChatMediaHandler,
  uploadGuestChatStaffMediaHandler,
} from "./guest-chat.controller.js";

function guestRateLimitKey(prefix: string, req: Request): string {
  const ctx = getContext();
  if (ctx.userId) return `${prefix}:staff:${ctx.userId}`;
  if (ctx.guestSessionId) return `${prefix}:session:${ctx.guestSessionId}`;
  const authorization = req.headers.authorization ?? "";
  if (authorization.startsWith("Bearer ")) {
    const digest = createHash("sha256")
      .update(authorization.slice("Bearer ".length).trim())
      .digest("hex")
      .slice(0, 16);
    return `${prefix}:token:${digest}`;
  }
  return `${prefix}:ip:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`;
}

function createGuestChatRateLimiter(
  prefix: string,
  limit: number,
  windowMs = 60_000,
  message = "操作过于频繁，请稍后再试",
) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    store: createRedisRateLimitStore(prefix),
    passOnStoreError: true,
    keyGenerator: (req) => guestRateLimitKey(prefix, req),
    handler: (_req, res, _next, options) => {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(options.windowMs / 1000))));
      fail(res, ERROR_CODES.RATE_LIMITED, message, 429);
    },
    // 开关独立于 NODE_ENV：测试/压测可显式关闭，生产默认开启
    skip: () => !env.GUEST_CHAT_RATE_LIMIT_ENABLED,
  });
}

/** 顾客发送消息限流：单桌 10 秒最多 10 条 + 每分钟 30 条（按桌台会话计数，换游客令牌也无法绕过） */
const guestChatSendBurstLimiter = createGuestChatRateLimiter(
  "guest-chat-send-burst",
  10,
  10_000,
  "消息发送太快，请稍后再试",
);
const guestChatSendRateLimiter = createGuestChatRateLimiter("guest-chat-send", 30);
/** 顾客上传聊天图片限流：单桌 10 秒最多 4 张 + 每分钟 10 张 */
const guestChatMediaBurstLimiter = createGuestChatRateLimiter(
  "guest-chat-media-burst",
  4,
  10_000,
  "图片发送太频繁，请稍后再试",
);
const guestChatMediaRateLimiter = createGuestChatRateLimiter("guest-chat-media", 10);
/** 员工回复限流：每员工 10 秒最多 10 条 + 每分钟 60 条（避免连点/脚本刷屏） */
const guestChatStaffSendBurstLimiter = createGuestChatRateLimiter(
  "guest-chat-staff-send-burst",
  10,
  10_000,
  "回复发送太快，请稍后再试",
);
const guestChatStaffSendRateLimiter = createGuestChatRateLimiter("guest-chat-staff-send", 60);
/** 员工发图限流：每员工 10 秒最多 5 张 + 每分钟 20 张 */
const guestChatStaffMediaBurstLimiter = createGuestChatRateLimiter(
  "guest-chat-staff-media-burst",
  5,
  10_000,
  "图片发送太频繁，请稍后再试",
);
const guestChatStaffMediaRateLimiter = createGuestChatRateLimiter("guest-chat-staff-media", 20);

export const guestChatConsumerRouter: Router = Router();
guestChatConsumerRouter.get("/", getGuestChatStateHandler);
guestChatConsumerRouter.get("/messages", listGuestChatMessagesHandler);
guestChatConsumerRouter.post(
  "/messages",
  guestChatSendBurstLimiter,
  guestChatSendRateLimiter,
  sendGuestChatMessageHandler,
);
guestChatConsumerRouter.post(
  "/media",
  guestChatMediaBurstLimiter,
  guestChatMediaRateLimiter,
  uploadGuestChatMediaHandler,
);
guestChatConsumerRouter.get("/media/:id", readGuestChatMediaHandler);

export const guestChatStaffRouter: Router = Router();
guestChatStaffRouter.use(authenticate, requirePasswordChanged);
guestChatStaffRouter.get("/overview", getGuestChatOverviewHandler);
guestChatStaffRouter.get("/messages", listGuestChatMessagesForStaffHandler);
guestChatStaffRouter.post(
  "/messages",
  guestChatStaffSendBurstLimiter,
  guestChatStaffSendRateLimiter,
  sendGuestChatStaffMessageHandler,
);
guestChatStaffRouter.post("/read", markGuestChatReadHandler);
guestChatStaffRouter.post(
  "/media",
  guestChatStaffMediaBurstLimiter,
  guestChatStaffMediaRateLimiter,
  uploadGuestChatStaffMediaHandler,
);
guestChatStaffRouter.get("/media/:id", readGuestChatStaffMediaHandler);