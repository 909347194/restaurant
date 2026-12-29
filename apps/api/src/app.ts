/**
 * 应用装配：中间件顺序 + 挂载模块路由。
 * 顺序是硬约定（后端规范 2 节）：限流在请求体解析之前；健康检查在鉴权之前；404 与错误中间件永远最后。
 */
import { createHash } from "node:crypto";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { API_VERSION } from "@restaurant/shared";
import { corsOrigins, env } from "./core/config/env.js";
import { errorHandler } from "./core/errors/error.middleware.js";
import { checkReadiness } from "./core/health/readiness.js";
import { pool } from "./infra/db/client.js";
import { getGuestChatRedis } from "./infra/cache/redis.client.js";
import { requestContext } from "./core/middleware/request-context.js";
import { createRedisRateLimitStore } from "./core/middleware/rate-limit.js";
import { notFound } from "./core/response/index.js";
import { agentRouter, guestAgentRouter } from "./modules/agent/agent.index.js";
import { authRouter } from "./modules/auth/auth.index.js";
import { cashShiftRouter } from "./modules/cash-shift/cash-shift.index.js";
import { chatRouter, serveChatMediaHandler } from "./modules/chat/chat.index.js";
import { guestChatStaffRouter } from "./modules/guest-chat/guest-chat.index.js";
import { storeInquiryStaffRouter } from "./modules/store-inquiry/store-inquiry.index.js";
import { dishRouter } from "./modules/dish/dish.index.js";
import { employeeRouter } from "./modules/employee/employee.index.js";
import { employeeGroupRouter } from "./modules/employee-group/employee-group.index.js";
import { consumerRouter } from "./modules/consumer/consumer.index.js";
import { financeRouter } from "./modules/finance/finance.index.js";
import { kdsRouter } from "./modules/kds/kds.index.js";
import { orderAdjustmentRouter } from "./modules/order/order-adjustment.route.js";
import { orderRouter } from "./modules/order/order.index.js";
import { notificationRouter } from "./modules/notification/notification.index.js";
import { operationLogRouter } from "./modules/operation-log/operation-log.index.js";
import { printRouter } from "./modules/print/print.index.js";
import { rbacRouter } from "./modules/rbac/rbac.route.js";
import { expenseRouter } from "./modules/expense/expense.index.js";
import { payableRouter, supplierRouter } from "./modules/payable/payable.index.js";
import { targetRouter } from "./modules/target/target.index.js";
import { reportRouter } from "./modules/report/report.index.js";
import { scheduleRouter } from "./modules/schedule/schedule.index.js";
import { payrollRouter } from "./modules/payroll/payroll.index.js";
import { announcementRouter } from "./modules/announcement/announcement.index.js";
import { attendanceRouter } from "./modules/attendance/attendance.index.js";
import { stockRouter } from "./modules/stock/stock.index.js";
import { settlementRouter } from "./modules/settlement/settlement.index.js";
import { tableSessionRouter } from "./modules/session/table-session.index.js";
import { storeRouter } from "./modules/store/store.index.js";

export function createApp(): Express {
  const app = express();

  // 0. 代理信任：前面是 Nginx（架构约定），必须显式声明跳数。
  // 不设时 req.ip 恒为代理地址，全局限流退化成「整站共用一个桶」，
  // 登录防爆破的 IP 维度也失效（见《后端工程规范》限流一节）。
  if (env.TRUST_PROXY_HOPS > 0) app.set("trust proxy", env.TRUST_PROXY_HOPS);

  // 1. 安全头、CORS（允许携带 Cookie 凭据，源必须是白名单不可用 *）
  app.use(helmet());
  app.use(cors({ origin: corsOrigins, credentials: true }));

  // 2. 全局限流——放在请求体解析之前；Redis 共享计数（多实例生效）。
  // 已登录/带令牌请求按令牌摘要分桶，避免门店 NAT 下多人共用出口 IP 互相误伤；匿名请求回退 IP。
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: 300,
      standardHeaders: "draft-7",
      legacyHeaders: false,
      store: createRedisRateLimitStore("global"),
      passOnStoreError: true,
      skip: (req) => req.path.startsWith("/health/"),
      keyGenerator: (req) => {
        const authorization = req.headers.authorization ?? "";
        if (authorization.startsWith("Bearer ")) {
          const digest = createHash("sha256")
            .update(authorization.slice("Bearer ".length).trim())
            .digest("hex")
            .slice(0, 16);
          return `tok:${digest}`;
        }
        return `ip:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`;
      },
    }),
  );

  // 3. 健康检查——放鉴权之前，探针不被 401 挡；liveness 绝不查依赖
  app.get("/health/live", (_req, res) =>
    res.status(200).json({ code: 0, data: { alive: true }, message: "" }),
  );
  app.get("/health/ready", async (_req, res) => {
    // readiness 必须反映依赖可用性：PostgreSQL SELECT 1 + Redis PING 均成功才 ready，失败/超时返回 503
    const result = await checkReadiness(
      () => pool.query("SELECT 1"),
      async () => {
        const redis = await getGuestChatRedis(1_000);
        await redis.ping();
      },
    );
    if (result.ready) {
      res.status(200).json({ code: 0, data: result, message: "" });
      return;
    }
    res.status(503).json({ code: 503, data: result, message: "依赖服务暂不可用" });
  });

  // 4. 请求上下文、Cookie 解析、请求体解析、业务路由（API 版本在 URL 上：/api/v1/...）
  // 常规业务 JSON 请求体上限 256KB；聊天图片/原图/语音均走二进制流或 Socket，不再需要大 JSON 包。
  app.use(requestContext);
  app.use(cookieParser());
  app.use(express.json({ limit: "256kb" }));
  // 门店群图片私有访问：不再挂公开静态目录，只接受服务端签发的短时签名 URL（exp+sig），
  // 禁止目录列举/嗅探；签名缺失、过期、篡改均 403。
  app.get("/uploads/chat/:fileName", serveChatMediaHandler);
  const api = `/api/${API_VERSION}`;
  // Agent：顾客路由必须先注册，否则 /agent/guest/* 会被员工路由的 authenticate 拦截
  app.use(`${api}/agent/guest`, guestAgentRouter);
  app.use(`${api}/agent`, agentRouter);
  app.use(`${api}/auth`, authRouter);
  app.use(`${api}/employees`, employeeRouter);
  app.use(`${api}/consumer`, consumerRouter);
  app.use(`${api}/finance`, financeRouter);
  app.use(`${api}/store`, storeRouter);
  app.use(`${api}/dishes`, dishRouter);
  app.use(`${api}/orders`, orderRouter);
  app.use(`${api}/order-adjustments`, orderAdjustmentRouter);
  app.use(`${api}/kds`, kdsRouter);
  app.use(`${api}/reports`, reportRouter);
  app.use(`${api}/expenses`, expenseRouter);
  app.use(`${api}/suppliers`, supplierRouter);
  app.use(`${api}/payables`, payableRouter);
  app.use(`${api}/targets`, targetRouter);
  app.use(`${api}/stock`, stockRouter);
  app.use(`${api}/print`, printRouter);
  app.use(`${api}/settlements`, settlementRouter);
  app.use(`${api}/table-sessions`, tableSessionRouter);
  app.use(`${api}/cash-shifts`, cashShiftRouter);
  app.use(`${api}/rbac`, rbacRouter);
  app.use(`${api}/operation-logs`, operationLogRouter);
  // 顾客接待聊天（员工端）必须先于通用 /chat 挂载，避免 /chat/guest/* 落入门店群路由
  app.use(`${api}/chat/guest`, guestChatStaffRouter);
  app.use(`${api}/chat/guest/inquiry`, storeInquiryStaffRouter);
  app.use(`${api}/chat`, chatRouter);
  app.use(`${api}/schedules`, scheduleRouter);
  app.use(`${api}/employee-groups`, employeeGroupRouter);
  app.use(`${api}/payroll`, payrollRouter);
  app.use(`${api}/announcements`, announcementRouter);
  app.use(`${api}/notifications`, notificationRouter);
  app.use(`${api}/attendance`, attendanceRouter);
  // 5. 404 兜底 → 全局错误中间件（永远最后）
  app.use(notFound);
  app.use(errorHandler);

  return app;
}
