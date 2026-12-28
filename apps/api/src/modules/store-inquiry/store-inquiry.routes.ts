/**
 * 门店咨询路由：
 * - 公开 `POST /consumer/store-chat/threads`（按 IP 限流）必须挂在 authenticateGuest 之前；
 * - 其余顾客接口挂 `authenticateStoreInquiry`（typ=store_inquiry，仅本线程）；
 * - 员工接口挂 `/chat/guest/inquiry`，沿用员工鉴权 + 已改初始密码，service 内校验本店在职。
 * 所有线程按 storeId 隔离，多门店切换后只看到当前门店的咨询。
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
import { authenticateStoreInquiry } from "../consumer/consumer.auth.js";
import {
  createStoreInquiryThreadHandler,
  getStoreInquiryStateHandler,
  listStoreInquiryMessagesForStaffHandler,
  listStoreInquiryMessagesHandler,
  markStoreInquiryReadHandler,
  readStoreInquiryMediaHandler,
  readStoreInquiryStaffMediaHandler,
  sendStoreInquiryMessageHandler,
  sendStoreInquiryStaffMessageHandler,
  uploadStoreInquiryMediaHandler,
  uploadStoreInquiryStaffMediaHandler,
} from "./store-inquiry.controller.js";

function inquiryRateLimitKey(prefix: string, req: Request): string {
  const ctx = getContext();
  if (ctx.userId) return `${prefix}:staff:${ctx.userId}`;
  if (ctx.guestInquiryThreadId) return `${prefix}:thread:${ctx.guestInquiryThreadId}`;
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

function createInquiryRateLimiter(prefix: string, limit: number, windowMs = 60_000, message = "操作过于频繁，请稍后再试") {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    store: createRedisRateLimitStore(prefix),
    passOnStoreError: true,
    keyGenerator: (req) => inquiryRateLimitKey(prefix, req),
    handler: (_req, res, _next, options) => {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(options.windowMs / 1000))));
      fail(res, ERROR_CODES.RATE_LIMITED, message, 429);
    },
    skip: () => !env.GUEST_CHAT_RATE_LIMIT_ENABLED,
  });
}

/** 新建线程按 IP 限流（无令牌）：每分钟 10 次，避免刷空线程 */
const createThreadLimiter = createInquiryRateLimiter("store-inquiry-create", 10);
const guestSendBurstLimiter = createInquiryRateLimiter("store-inquiry-send-burst", 10, 10_000, "消息发送太快，请稍后再试");
const guestSendLimiter = createInquiryRateLimiter("store-inquiry-send", 30);
const guestMediaBurstLimiter = createInquiryRateLimiter("store-inquiry-media-burst", 4, 10_000, "图片发送太频繁，请稍后再试");
const guestMediaLimiter = createInquiryRateLimiter("store-inquiry-media", 10);
const staffSendBurstLimiter = createInquiryRateLimiter("store-inquiry-staff-send-burst", 10, 10_000, "回复发送太快，请稍后再试");
const staffSendLimiter = createInquiryRateLimiter("store-inquiry-staff-send", 60);
const staffMediaBurstLimiter = createInquiryRateLimiter("store-inquiry-staff-media-burst", 5, 10_000, "图片发送太频繁，请稍后再试");
const staffMediaLimiter = createInquiryRateLimiter("store-inquiry-staff-media", 20);

/** 公开：创建门店咨询线程（须挂在 authenticateGuest 之前） */
export const storeInquiryPublicRouter: Router = Router();
storeInquiryPublicRouter.post("/threads", createThreadLimiter, createStoreInquiryThreadHandler);

/** 顾客端：咨询令牌鉴权后的本线程接口（挂 /consumer/store-chat） */
export const storeInquiryConsumerRouter: Router = Router();
storeInquiryConsumerRouter.use(authenticateStoreInquiry);
storeInquiryConsumerRouter.get("/", getStoreInquiryStateHandler);
storeInquiryConsumerRouter.get("/messages", listStoreInquiryMessagesHandler);
storeInquiryConsumerRouter.post(
  "/messages",
  guestSendBurstLimiter,
  guestSendLimiter,
  sendStoreInquiryMessageHandler,
);
storeInquiryConsumerRouter.post(
  "/media",
  guestMediaBurstLimiter,
  guestMediaLimiter,
  uploadStoreInquiryMediaHandler,
);
storeInquiryConsumerRouter.get("/media/:id", readStoreInquiryMediaHandler);

/** 员工端：门店咨询接口（挂 /api/v1/chat/guest/inquiry） */
export const storeInquiryStaffRouter: Router = Router();
storeInquiryStaffRouter.use(authenticate, requirePasswordChanged);
storeInquiryStaffRouter.get("/messages", listStoreInquiryMessagesForStaffHandler);
storeInquiryStaffRouter.post(
  "/messages",
  staffSendBurstLimiter,
  staffSendLimiter,
  sendStoreInquiryStaffMessageHandler,
);
storeInquiryStaffRouter.post("/read", markStoreInquiryReadHandler);
storeInquiryStaffRouter.post(
  "/media",
  staffMediaBurstLimiter,
  staffMediaLimiter,
  uploadStoreInquiryStaffMediaHandler,
);
storeInquiryStaffRouter.get("/media/:id", readStoreInquiryStaffMediaHandler);
