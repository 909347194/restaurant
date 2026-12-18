/**
 * 服务器启动 + 优雅关闭（与 app.ts 分离，测试可直接测应用不起端口）。
 * 启动顺序：先连依赖 → 监听端口；关闭顺序：先断流量 → 排空在途请求 → 关资源。
 */
import { createApp } from "./app.js";
import { env } from "./core/config/env.js";
import { startTokenCleanup, stopTokenCleanup } from "./core/jobs/token-cleanup.js";
import { pinoLogger } from "./core/middleware/logger.js";
import { closeDb } from "./infra/db/client.js";

const app = createApp();
startTokenCleanup();
const server = app.listen(env.PORT, () => {
  pinoLogger.info(`API listening on :${env.PORT} [${env.NODE_ENV}]`);
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  pinoLogger.info(`received ${signal}, shutting down...`);
  // 1. 停止接新流量（生产环境由 Nginx/readiness 探针配合摘除）
  server.close(async () => {
    // 2. 停定时任务 → 排空后关闭外部连接：Socket.IO、Redis 后续接入；PostgreSQL 连接池先关
    stopTokenCleanup();
    try {
      await closeDb();
    } catch (err) {
      pinoLogger.error({ err }, "close db failed");
    }
    pinoLogger.info("bye");
    process.exit(0);
  });
  // 3. 宽限上限，兜底强退
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
