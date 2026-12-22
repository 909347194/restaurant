/**
 * 服务器启动 + 优雅关闭（与 app.ts 分离，测试可直接测应用不起端口）。
 * 启动顺序：先连依赖 → 监听端口；关闭顺序：先断流量 → 排空在途请求 → 关资源。
 */
import { createApp } from "./app.js";
import { env } from "./core/config/env.js";
import { startTokenCleanup, stopTokenCleanup } from "./core/jobs/token-cleanup.js";
import { startPrintJobs, stopPrintJobs } from "./core/jobs/print-timeout.js";
import { startSessionIdle, stopSessionIdle } from "./core/jobs/session-idle.js";
import { startChatRetention, stopChatRetention } from "./core/jobs/chat-retention.js";
import {
  startGuestChatCleanup,
  startGuestChatPushWorker,
  stopGuestChatCleanup,
  stopGuestChatPushWorker,
} from "./modules/guest-chat/guest-chat.index.js";
import { pinoLogger } from "./core/middleware/logger.js";
import { closeDb } from "./infra/db/client.js";
import { closeRedis } from "./infra/cache/redis.client.js";
import { closeSocket, initSocket } from "./infra/socket/socket.gateway.js";

const app = createApp();
startTokenCleanup();
startPrintJobs();
startSessionIdle();
startChatRetention();
// 先清掉上次进程残留的临时图片目录，再开始监听，避免启动瞬间误删新上传图片
await startGuestChatCleanup();
await startGuestChatPushWorker();
const server = app.listen(env.PORT, () => {
  // HTTP server 起来后挂 Socket.IO：共用同一端口，握手鉴权见 infra/socket。
  initSocket(server);
  pinoLogger.info(`API listening on :${env.PORT} [${env.NODE_ENV}]`);
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  pinoLogger.info(`received ${signal}, shutting down...`);
  // 1. 停止接新流量（生产环境由 Nginx/readiness 探针配合摘除）
  server.close(async () => {
    // 2. 停定时任务 → 排空后关闭外部连接：先断 Socket.IO 新推送，再关库（顺序见后端规范 8 节）
    stopTokenCleanup();
    stopPrintJobs();
    stopSessionIdle();
    stopChatRetention();
    stopGuestChatCleanup();
    try {
      await stopGuestChatPushWorker();
    } catch (err) {
      pinoLogger.error({ err }, "stop guest chat push worker failed");
    }
    try {
      await closeSocket();
    } catch (err) {
      pinoLogger.error({ err }, "close socket failed");
    }
    try {
      await closeDb();
    } catch (err) {
      pinoLogger.error({ err }, "close db failed");
    }
    try {
      await closeRedis();
    } catch (err) {
      pinoLogger.error({ err }, "close redis failed");
    }
    pinoLogger.info("bye");
    process.exit(0);
  });
  // 3. 宽限上限，兜底强退
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
