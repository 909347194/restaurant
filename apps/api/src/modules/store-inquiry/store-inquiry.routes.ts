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
import { createRedisRateLimitStore, normalizeIpForKey } from "../../core/middleware/rate-limit.js";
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
  return `${prefix}:ip:${normalizeIpForKey(req.ip ?? req.socket.remoteAddress ?? "unknown")}`;
}

/**
 * 跨线程按出口 IP 聚合：键不取咨询令牌/线程，避免攻击者批量建线程后绕过单线程限流。
 * IPv6 归一到 /56 网段，避免轮换同网段地址绕过。
 */
function inquiryIpRateLimitKey(prefix: string, req: Request): string {
  return `${prefix}:ip:${normalizeIpForKey(req.ip ?? req.socket.remoteAddress ?? "unknown")}`;
}

function createInquiryRateLimiter(
  prefix: string,
  limit: number,
  windowMs = 60_000,
  message = "操作过于频繁，请稍后再试",
  keyOf: (prefix: string, req: Request) => string = inquiryRateLimitKey,
) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    store: createRedisRateLimitStore(prefix),
    passOnStoreError: true,
    keyGenerator: (req) => keyOf(prefix, req),
    handler: (_req, res, _next, options) => {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(options.windowMs / 1000))));
      fail(res, ERROR_CODES.RATE_LIMITED, message, 429);
    },
    skip: () => !env.GUEST_CHAT_RATE_LIMIT_ENABLED,
  });
}

/**
 * 新建线程按 IP 双窗口限流（无令牌）：每分钟 + 每小时各一个桶，叠加挡住脚本批量建线程。
 * 单店每日新建总量在 service 内再做一层兜底（防多 IP 轮换刷空线程占 Redis 内存）。
 */
const createThreadMinuteLimiter = createInquiryRateLimiter(
  "store-inquiry-create-minute",
  env.STORE_INQUIRY_CREATE_PER_MINUTE,
  60_000,
  "发起咨询过于频繁，请稍后再试",
  inquiryIpRateLimitKey,
);
const createThreadHourLimiter = createInquiryRateLimiter(
  "store-inquiry-create-hour",
  env.STORE_INQUIRY_CREATE_PER_HOUR,
  60 * 60 * 1000,
  "发起咨询过于频繁，请稍后再试",
  inquiryIpRateLimitKey,
);
/** 同一 IP 跨线程发送聚合限流：批量建线程后每条线程单独发仍会被 IP 桶拦住 */
const guestSendIpBurstLimiter = createInquiryRateLimiter(
  "store-inquiry-send-ip-burst",
  env.STORE_INQUIRY_IP_SEND_BURST,
  10_000,
  "消息发送太快，请稍后再试",
  inquiryIpRateLimitKey,
);
const guestSendIpLimiter = createInquiryRateLimiter(
  "store-inquiry-send-ip",
  env.STORE_INQUIRY_IP_SEND_PER_MINUTE,
  60_000,
  "操作过于频繁，请稍后再试",
  inquiryIpRateLimitKey,
);
const guestSendBurstLimiter = createInquiryRateLimiter("store-inquiry-send-burst", 10, 10_000, "消息发送太快，请稍后再试");
const guestSendLimiter = createInquiryRateLimiter("store-inquiry-send", 30);
/** 同一 IP 跨线程图片上传聚合限流 */
const guestMediaIpLimiter = createInquiryRateLimiter(
  "store-inquiry-media-ip",
  env.STORE_INQUIRY_IP_MEDIA_PER_MINUTE,
  60_000,
  "图片发送太频繁，请稍后再试",
  inquiryIpRateLimitKey,
);
const guestMediaBurstLimiter = createInquiryRateLimiter("store-inquiry-media-burst", 4, 10_000, "图片发送太频繁，请稍后再试");
const guestMediaLimiter = createInquiryRateLimiter("store-inquiry-media", 10);
const staffSendBurstLimiter = createInquiryRateLimiter("store-inquiry-staff-send-burst", 10, 10_000, "回复发送太快，请稍后再试");
const staffSendLimiter = createInquiryRateLimiter("store-inquiry-staff-send", 60);
const staffMediaBurstLimiter = createInquiryRateLimiter("store-inquiry-staff-media-burst", 5, 10_000, "图片发送太频繁，请稍后再试");
const staffMediaLimiter = createInquiryRateLimiter("store-inquiry-staff-media", 20);

/** 公开：创建门店咨询线程（须挂在 authenticateGuest 之前） */
export const storeInquiryPublicRouter: Router = Router();
storeInquiryPublicRouter.post(
  "/threads",
  createThreadMinuteLimiter,
  createThreadHourLimiter,
  createStoreInquiryThreadHandler,
);

/**
 * 顾客端：咨询接口（挂 /consumer/store-chat）。
 * POST 先过 IP 聚合限流再鉴权：超限请求不触发鉴权里的 Redis 读与会话 TTL 续期；
 * 鉴权通过后再过单线程限流（键依赖上下文里的 threadId）。
 */
export const storeInquiryConsumerRouter: Router = Router();
storeInquiryConsumerRouter.get("/", authenticateStoreInquiry, getStoreInquiryStateHandler);
storeInquiryConsumerRouter.get("/messages", authenticateStoreInquiry, listStoreInquiryMessagesHandler);
storeInquiryConsumerRouter.post(
  "/messages",
  guestSendIpBurstLimiter,
  guestSendIpLimiter,
  authenticateStoreInquiry,
  guestSendBurstLimiter,
  guestSendLimiter,
  sendStoreInquiryMessageHandler,
);
storeInquiryConsumerRouter.post(
  "/media",
  guestMediaIpLimiter,
  authenticateStoreInquiry,
  guestMediaBurstLimiter,
  guestMediaLimiter,
  uploadStoreInquiryMediaHandler,
);
storeInquiryConsumerRouter.get("/media/:id", authenticateStoreInquiry, readStoreInquiryMediaHandler);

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
