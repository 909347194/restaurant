/**
 * chat route：独立前缀 /api/v1/chat（门店全员群 · 对讲机式即时沟通）。
 * 读/写门槛：登录 + 已改初始密码；不额外要求管理权限——普通员工也要能全员互通。
 * 门店归属与是否可发言在 service 内按 ALS 身份 + resolveStoreScope 判定。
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
  getStoreGroupHandler,
  getStoreUnreadHandler,
  listStoreChatGroupsHandler,
  listStoreChatMessagesHandler,
  markStoreChatReadHandler,
  sendStoreChatImageBinaryHandler,
  sendStoreChatImageHandler,
  sendStoreChatMessageHandler,
  uploadStoreChatImageOriginalHandler,
} from "./chat.controller.js";

function chatUserKey(req: Request): string {
  const userId = getContext().userId;
  if (userId) return `user:${userId}`;
  const authorization = req.headers.authorization ?? "";
  if (authorization.startsWith("Bearer ")) {
    const digest = createHash("sha256")
      .update(authorization.slice("Bearer ".length).trim())
      .digest("hex")
      .slice(0, 16);
    return `token:${digest}`;
  }
  return `ip:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`;
}

/** 按登录员工固定窗口限流，返回统一 429 与 Retry-After；Redis 故障时 passOnStoreError 放行避免误伤正常沟通 */
function createChatUserRateLimiter(prefix: string, windowMs: number, limit: number, message: string) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    store: createRedisRateLimitStore(prefix),
    passOnStoreError: true,
    keyGenerator: (req) => `${prefix}:${chatUserKey(req)}`,
    handler: (_req, res, _next, options) => {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(options.windowMs / 1000))));
      fail(res, ERROR_CODES.RATE_LIMITED, message, 429);
    },
    skip: () => !env.STORE_CHAT_RATE_LIMIT_ENABLED,
  });
}

function minuteAndBurstLimiters(
  name: string,
  minuteLimit: number,
  message: string,
  burstLimit = Math.max(2, Math.ceil(minuteLimit / 5)),
): [ReturnType<typeof createChatUserRateLimiter>, ReturnType<typeof createChatUserRateLimiter>] {
  return [
    createChatUserRateLimiter(`${name}-burst`, 10_000, burstLimit, message),
    createChatUserRateLimiter(`${name}-minute`, 60_000, minuteLimit, message),
  ];
}

// 文字防刷屏：每人 10 秒最多 6 条、每分钟最多 30 条（默认值，可用环境变量调整）
const [textBurstLimiter, textMinuteLimiter] = minuteAndBurstLimiters(
  "store-chat-text",
  env.STORE_CHAT_TEXT_LIMIT_PER_MINUTE,
  "消息发送太快，请稍后再试",
);
const [imageBurstLimiter, imageMinuteLimiter] = minuteAndBurstLimiters(
  "store-chat-image",
  env.STORE_CHAT_IMAGE_LIMIT_PER_MINUTE,
  "图片发送太频繁，请稍后再试",
  10,
);
const [originalBurstLimiter, originalMinuteLimiter] = minuteAndBurstLimiters(
  "store-chat-original",
  env.STORE_CHAT_ORIGINAL_LIMIT_PER_MINUTE,
  "原图上传太频繁，请稍后再试",
  10,
);

export const chatRouter: Router = Router();
chatRouter.use(authenticate, requirePasswordChanged);
chatRouter.get("/store", getStoreGroupHandler);
// 群聊列表：门店员工只返回本店 1 条；总部职能域返回数据范围内全部门店群（未读 + 最新消息）
chatRouter.get("/groups", listStoreChatGroupsHandler);
chatRouter.get("/messages", listStoreChatMessagesHandler);
chatRouter.post("/messages", textBurstLimiter, textMinuteLimiter, sendStoreChatMessageHandler);
// 拍照发图片：聊天展示用压缩图，服务端校验 JPEG 后写本地目录，DB 只存相对 URL（随 90 天保留期清理）
chatRouter.post("/images", imageBurstLimiter, imageMinuteLimiter, sendStoreChatImageHandler);
// 压缩图二进制流式上传（Content-Type: image/jpeg，元数据在 query）——旧 Base64 接口保留过渡
chatRouter.post(
  "/images/binary",
  imageBurstLimiter,
  imageMinuteLimiter,
  sendStoreChatImageBinaryHandler,
);
// 补传原图：正文为图片二进制流（JPEG/PNG/WebP），保存到相册时用；不阻塞消息发送，失败保持 PENDING 可重试。
// 不再使用 express.raw：service 内边读边写盘（限制 20MB），避免整包内存驻留。
chatRouter.post(
  "/images/:messageId/original",
  originalBurstLimiter,
  originalMinuteLimiter,
  uploadStoreChatImageOriginalHandler,
);
// 未读：GET 只读查询（无门店群时返回 unreadCount=0，不报错）；POST 标记已读到服务端当前时刻
chatRouter.get("/unread", getStoreUnreadHandler);
chatRouter.post("/read", markStoreChatReadHandler);
