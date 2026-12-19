/**
 * Socket.IO 网关：KDS 实时接单 / 状态流转 + 打印任务下发/回执/客户端注册的推送通道。
 * 架构依据：《系统架构设计》§2/§3.2/§7.1/§7.2/§8.3/§9、《后端工程规范》Socket.IO 鉴权条。
 *
 * 约定：
 * - 握手时鉴权（不是连上后）：复用 HTTP 同一套 JWT 校验 + 实时查员工状态；
 * - 按门店 Room 隔离，客户端只能收到自己数据范围内门店的事件；
 * - 单店账号进连即加入本店 Room；跨店账号（超管/财务）通过 join-store 二次校验后订阅；
 * - ALS 上下文注入：握手期间用 als.run 包住，让 resolveStoreScope 能读到身份；
 * - 打印：桌面端 register 后拉取本店 PENDING 任务重连补发；回执按 taskNo 幂等推进状态机；
 *   所有 print 事件处理器包 try/catch（避免异步 unhandled rejection），失败回 ack(false)。
 */
import type { Server as HttpServer } from "node:http";
import { Server as SocketServer, type Socket } from "socket.io";
import {
  SOCKET_CLIENT_EVENTS,
  SOCKET_EVENTS,
  printAckPayloadSchema,
  printClientRoom,
  registerPrintClientSchema,
  storeRoom,
  type KdsTicketEventPayload,
  type PrintAckPayload,
  type RoleCode,
} from "@restaurant/shared";
import { verifyAccessToken } from "../../core/auth/jwt.js";
import { als, type RequestContext } from "../../core/context/als.js";
import { getAuthState } from "../../modules/employee/employee.service.js";
import {
  dispatchPending,
  findTaskStoreByTaskNo,
  handlePrintAck,
} from "../../modules/print/print.service.js";
import { resolveStoreScope } from "../../modules/store/store.scope.js";
import { corsOrigins } from "../../core/config/env.js";
import { pinoLogger } from "../../core/middleware/logger.js";

interface SocketIdentity {
  userId: string;
  storeId: string | null;
  roles: RoleCode[];
  storeIds: string[];
}

let io: SocketServer | null = null;

/** 从握手参数里取 access token（authorization 头或 auth.token） */
function extractToken(socket: Socket): string {
  const fromAuth = socket.handshake.auth?.token;
  if (typeof fromAuth === "string" && fromAuth.startsWith("Bearer ")) {
    return fromAuth.slice("Bearer ".length).trim();
  }
  if (typeof fromAuth === "string" && fromAuth) return fromAuth;
  const header = socket.handshake.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice("Bearer ".length).trim();
  return "";
}

/**
 * 在 ALS 上下文里执行门店范围解析（resolveStoreScope 依赖 getContext 读身份）。
 */
async function withIdentity<T>(identity: Pick<SocketIdentity, "userId" | "storeId" | "roles">, fn: () => Promise<T>): Promise<T> {
  const ctx: RequestContext = {
    requestId: `socket-${identity.userId}`,
    userId: identity.userId,
    identityType: "employee",
    storeId: identity.storeId ?? undefined,
    roles: identity.roles,
  };
  return als.run(ctx, fn);
}

/** 事件处理器统一 try/catch，避免异步 handler 抛错变成 unhandled rejection */
function safeAsync(name: string, fn: () => Promise<void>): void {
  void fn().catch((err) => {
    pinoLogger.error({ err, event: name }, `socket handler failed: ${name}`);
  });
}

/**
 * 挂接到 HTTP server。握手中间件鉴权成功后：
 * - 单店账号：自动加入本店 Room；
 * - 跨店账号（超管/财务）：不预加入任何 Room，等 join-store 明确订阅。
 */
export function initSocket(httpServer: HttpServer): SocketServer {
  io = new SocketServer(httpServer, {
    cors: { origin: corsOrigins, credentials: true },
  });

  io.use(async (socket, next) => {
    try {
      const token = extractToken(socket);
      if (!token) {
        next(new Error("UNAUTHORIZED: 缺少凭证"));
        return;
      }
      const payload = verifyAccessToken(token);
      if (!payload) {
        next(new Error("UNAUTHORIZED: 凭证无效或过期"));
        return;
      }
      const state = await getAuthState(payload.sub);
      if (!state || state.status !== "ACTIVE" || state.tokenVersion !== payload.ver) {
        next(new Error("UNAUTHORIZED: 凭证已失效"));
        return;
      }
      const authUser = state.authUser;
      const scope = await withIdentity(
        { userId: authUser.id, storeId: authUser.storeId, roles: authUser.roles },
        () => resolveStoreScope(),
      );

      const identity: SocketIdentity = {
        userId: authUser.id,
        storeId: authUser.storeId,
        roles: authUser.roles,
        storeIds: scope.storeIds,
      };
      socket.data.identity = identity;

      // 单店账号（非跨店）进连即加入本店 Room
      if (!scope.crossStore && authUser.storeId) {
        await socket.join(storeRoom(authUser.storeId));
      }
      next();
    } catch (err) {
      pinoLogger.error({ err }, "socket handshake auth failed");
      next(new Error("UNAUTHORIZED: 鉴权异常"));
    }
  });

  io.on("connection", (socket) => {
    const identity = socket.data.identity as SocketIdentity;

    // 跨店账号切换订阅门店：必须在数据范围内
    socket.on(
      SOCKET_CLIENT_EVENTS.JOIN_STORE,
      async (payload: { storeId?: string }, ack?: (ok: boolean) => void) => {
        const storeId = payload?.storeId;
        if (!storeId || !identity.storeIds.includes(storeId)) {
          ack?.(false);
          return;
        }
        await socket.join(storeRoom(storeId));
        ack?.(true);
      },
    );

    /**
     * 打印客户端注册：桌面端上报 clientId + 门店。
     * - 二次校验门店在身份范围内；
     * - 加入打印客户端 Room（精确路由）与本店 Room；
     * - 拉取本店 PENDING 任务逐条下发（重连补发，只补 PENDING，绝不补 SENT/UNKNOWN）；
     * - ack 返回补发条数。
     */
    socket.on(
      SOCKET_CLIENT_EVENTS.REGISTER_PRINT_CLIENT,
      (raw: unknown, ack?: (result: { ok: boolean; dispatched: number }) => void) => {
        safeAsync(SOCKET_CLIENT_EVENTS.REGISTER_PRINT_CLIENT, async () => {
          const parsed = registerPrintClientSchema.safeParse(raw);
          if (!parsed.success || !identity.storeIds.includes(parsed.data.storeId)) {
            ack?.({ ok: false, dispatched: 0 });
            return;
          }
          const { clientId, storeId } = parsed.data;
          await socket.join(printClientRoom(clientId));
          await socket.join(storeRoom(storeId));

          // 重连补发：只取该门店 PENDING 任务；dispatchPending 原子置 SENT 并返回 payload
          const payloads = await withIdentity(
            { userId: identity.userId, storeId: identity.storeId, roles: identity.roles },
            () => dispatchPending(storeId),
          );
          // 补发只推给注册的这台客户端（精确路由），避免同店多机重复出纸
          for (const p of payloads) {
            socket.emit(SOCKET_EVENTS.PRINT_TASK_DISPATCH, p);
          }
          ack?.({ ok: true, dispatched: payloads.length });
        });
      },
    );

    /**
     * 打印结果回执：桌面端回报 printed / failed-before-print / unknown-after-send。
     * service 按 taskNo 幂等推进状态机；ack 返回是否受理。
     */
    socket.on(
      SOCKET_CLIENT_EVENTS.PRINT_TASK_ACK,
      (raw: unknown, ack?: (result: { ok: boolean }) => void) => {
        safeAsync(SOCKET_CLIENT_EVENTS.PRINT_TASK_ACK, async () => {
          const parsed = printAckPayloadSchema.safeParse(raw);
          if (!parsed.success) {
            ack?.({ ok: false });
            return;
          }
          const payload: PrintAckPayload = parsed.data;

          // 回执任务须属于该客户端数据范围内的门店，防止跨店伪造回执
          const taskStoreId = await findTaskStoreByTaskNo(payload.taskNo);
          if (taskStoreId && !identity.storeIds.includes(taskStoreId)) {
            ack?.({ ok: false });
            return;
          }
          await handlePrintAck(payload);
          ack?.({ ok: true });
        });
      },
    );

    socket.emit(SOCKET_EVENTS.READY, { storeIds: identity.storeIds });
  });

  pinoLogger.info("Socket.IO gateway initialized");
  return io;
}

/**
 * 向某门店 Room 推送事件。网关未初始化（如测试直接 createApp 不起 server）时静默忽略，
 * 保证 service 层无需感知传输层是否存在。
 */
export function emitToStore(storeId: string, event: string, payload: KdsTicketEventPayload): void {
  if (!io) return;
  io.to(storeRoom(storeId)).emit(event, payload);
}

/**
 * 新任务/补打任务的实时下发：仅当目标门店 Room 有在线客户端时才 dispatch，
 * 否则保持 PENDING 等重连补发——避免把任务标记成 SENT 却无人接收、最终误转 UNKNOWN。
 * dispatchPending 原子置 SENT 并返回 payload，随后向门店 Room 广播（客户端按 printerCode/clientId 过滤）。
 */
export async function pushPendingToStore(storeId: string): Promise<number> {
  if (!io) return 0;
  try {
    const room = io.sockets.adapter.rooms.get(storeRoom(storeId));
    if (!room || room.size === 0) return 0;
    const payloads = await dispatchPending(storeId);
    for (const p of payloads) {
      io.to(storeRoom(storeId)).emit(SOCKET_EVENTS.PRINT_TASK_DISPATCH, p);
    }
    return payloads.length;
  } catch (err) {
    // 下发是 Best-Effort：推送失败不回滚已提交的业务，任务留在 PENDING 等重连补发
    pinoLogger.warn({ err, storeId }, "print dispatch push failed; business kept");
    return 0;
  }
}

/** 优雅关闭：断开所有连接并释放网关 */
export async function closeSocket(): Promise<void> {
  if (!io) return;
  const server = io;
  io = null;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/** 仅供测试：注入/复位网关实例 */
export function __setSocketForTest(instance: SocketServer | null): void {
  io = instance;
}
