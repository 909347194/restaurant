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
import { randomUUID } from "node:crypto";
import { Server as SocketServer, type Socket } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import { Redis } from "ioredis";
import {
  SOCKET_CLIENT_EVENTS,
  SOCKET_EVENTS,
  kdsStoreRoom,
  printAckPayloadSchema,
  printClientRoom,
  registerPrintClientSchema,
  sendStoreChatVoiceSchema,
  consumerInquiryRoom,
  consumerSessionRoom,
  consumerStoreRoom,
  storeRoom,
  type ConsumerOrderCreatedEventPayload,
  type PrintAckPayload,
  type RoleCode,
  type StoreChatVoiceSendAck,
} from "@restaurant/shared";
import { verifyAccessToken } from "../../core/auth/jwt.js";
import { verifyGuestToken, verifyStoreInquiryToken } from "../../core/auth/guest-jwt.js";
import { verifyKdsEmbedToken } from "../../core/auth/kds-embed-jwt.js";
import { als, type RequestContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { getAuthState } from "../../modules/employee/employee.service.js";
import { resolveStoreChatSender } from "../../modules/chat/chat.auth.js";
import { guestChatStore } from "../../modules/guest-chat/guest-chat.store.js";
import {
  dispatchPending,
  findTaskStoreByTaskNo,
  handlePrintAck,
} from "../../modules/print/print.service.js";
import { resolveStoreScope } from "../../modules/store/store.scope.js";
import { sessionRepo } from "../../modules/session/table-session.repo.js";
import { corsOrigins, env } from "../../core/config/env.js";
import { consumeRateLimit } from "../../core/middleware/rate-limit.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { createRedisConnection } from "../cache/redis.client.js";

interface SocketIdentity {
  userId: string;
  storeId: string | null;
  orgUnitId: string | null;
  roles: RoleCode[];
  storeIds: string[];
}

/** 顾客游客连接身份：只允许订阅本桌会话与门店菜单只读 Room */
interface GuestSocketIdentity {
  guestId: string;
  storeId: string;
  sessionId: string;
}

let io: SocketServer | null = null;
let adapterClients: { pub: Redis; sub: Redis } | null = null;

/**
 * 给 Socket.IO Server 挂 Redis Adapter（pub/sub 双连接，多实例房间广播）。
 * 导出供集成测试直接构造两个独立 Server 验证跨实例投递。
 */
export function attachRedisAdapter(server: SocketServer): { pub: Redis; sub: Redis } {
  const pub = createRedisConnection({ maxRetriesPerRequest: null, enableReadyCheck: false });
  const sub = pub.duplicate();
  const onError = (err: Error) =>
    pinoLogger.warn({ err }, "socket.io redis adapter connection error");
  pub.on("error", onError);
  sub.on("error", onError);
  server.adapter(createAdapter(pub, sub));
  return { pub, sub };
}

/**
 * 在线打印客户端注册表：clientId → 该客户端声明可处理的打印机编码。
 * 用于精确路由——任务只发给声明了目标 printerCode 的那台，避免同店多机重复出纸。
 * 断连时按 socket.id 反查清理，防止残留导致任务发给已离线客户端。
 */
const printClients = new Map<
  string,
  { socketId: string; storeId: string; printerCodes: string[] }
>();

/** 取本店在线客户端声明过的打印机编码并集（去重） */
function onlinePrinterCodes(storeId: string): string[] {
  const codes = new Set<string>();
  for (const c of printClients.values()) {
    if (c.storeId !== storeId) continue;
    for (const code of c.printerCodes) codes.add(code);
  }
  return [...codes];
}

/** 找本店声明了某编码且在线的客户端（取最早注册的一台，保证一单一机出纸） */
function clientForPrinter(storeId: string, printerCode: string): string | null {
  for (const [clientId, c] of printClients) {
    if (c.storeId === storeId && c.printerCodes.includes(printerCode)) return clientId;
  }
  return null;
}

/** 断开连接时移除所有归属该 socket 的客户端注册（同 socket 可能注册多次） */
function unregisterBySocket(socketId: string): void {
  for (const [clientId, c] of printClients) {
    if (c.socketId === socketId) printClients.delete(clientId);
  }
}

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
async function withIdentity<T>(
  identity: Pick<SocketIdentity, "userId" | "storeId" | "orgUnitId" | "roles">,
  fn: () => Promise<T>,
): Promise<T> {
  const ctx: RequestContext = {
    requestId: `socket-${identity.userId}`,
    userId: identity.userId,
    identityType: "employee",
    storeId: identity.storeId ?? undefined,
    orgUnitId: identity.orgUnitId ?? undefined,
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
  adapterClients = attachRedisAdapter(io);

  io.use(async (socket, next) => {
    try {
      const token = extractToken(socket);
      if (!token) {
        next(new Error("UNAUTHORIZED: 缺少凭证"));
        return;
      }

      // 顾客游客令牌（独立密钥 + typ=guest）：只加入本桌会话 Room 与门店菜单只读 Room
      const guestClaims = verifyGuestToken(token);
      if (guestClaims) {
        const session = await sessionRepo.findById(guestClaims.sessionId);
        if (!session || session.storeId !== guestClaims.storeId) {
          next(new Error("UNAUTHORIZED: 桌台会话不存在或已失效"));
          return;
        }
        const guestIdentity: GuestSocketIdentity = {
          guestId: guestClaims.sub,
          storeId: guestClaims.storeId,
          sessionId: guestClaims.sessionId,
        };
        socket.data.guestIdentity = guestIdentity;
        await socket.join(consumerSessionRoom(guestIdentity.sessionId));
        await socket.join(consumerStoreRoom(guestIdentity.storeId));
        next();
        return;
      }

      // 门店咨询令牌（typ=store_inquiry）：只加入本咨询线程 Room，不进入员工/桌会话房间
      const inquiryClaims = verifyStoreInquiryToken(token);
      if (inquiryClaims) {
        const meta = await guestChatStore.getSessionMeta(inquiryClaims.threadId);
        if (!meta || meta.storeId !== inquiryClaims.storeId || meta.scope !== "STORE") {
          next(new Error("UNAUTHORIZED: 咨询已过期，请重新联系门店"));
          return;
        }
        socket.data.inquiryIdentity = {
          guestId: inquiryClaims.sub,
          storeId: inquiryClaims.storeId,
          threadId: inquiryClaims.threadId,
        };
        await socket.join(consumerInquiryRoom(inquiryClaims.threadId));
        next();
        return;
      }

      // App 内嵌后厨看板只读令牌（独立 typ + 专属 Room）：只收 KDS 事件，不注册任何员工写事件
      const kdsEmbedClaims = verifyKdsEmbedToken(token);
      if (kdsEmbedClaims) {
        const state = await getAuthState(kdsEmbedClaims.sub);
        if (!state || state.status !== "ACTIVE" || state.tokenVersion !== kdsEmbedClaims.ver) {
          next(new Error("UNAUTHORIZED: 凭证已失效"));
          return;
        }
        socket.data.kdsEmbedStoreId = kdsEmbedClaims.storeId;
        await socket.join(kdsStoreRoom(kdsEmbedClaims.storeId));
        next();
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
        {
          userId: authUser.id,
          storeId: authUser.storeId,
          orgUnitId: authUser.orgUnitId,
          roles: authUser.roles,
        },
        () => resolveStoreScope(),
      );

      const identity: SocketIdentity = {
        userId: authUser.id,
        storeId: authUser.storeId,
        orgUnitId: authUser.orgUnitId,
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
    const guestIdentity = socket.data.guestIdentity as GuestSocketIdentity | undefined;
    if (guestIdentity) {
      // 顾客端只收实时事件，不注册员工端 JOIN_STORE / 打印客户端事件
      socket.emit(SOCKET_EVENTS.READY, {
        guest: true,
        storeId: guestIdentity.storeId,
        sessionId: guestIdentity.sessionId,
      });
      return;
    }

    // 门店咨询访客连接：握手时已加入本线程 Room，只被动接收该线程消息；
    // 不注册任何员工端事件（否则下面按 identity.storeIds 取数据范围会抛错把进程带崩）
    const inquiryIdentity = socket.data.inquiryIdentity as
      | { guestId: string; storeId: string; threadId: string }
      | undefined;
    if (inquiryIdentity) {
      socket.emit(SOCKET_EVENTS.READY, {
        inquiry: true,
        storeId: inquiryIdentity.storeId,
        threadId: inquiryIdentity.threadId,
      });
      return;
    }

    const kdsEmbedStoreId = socket.data.kdsEmbedStoreId as string | undefined;
    if (kdsEmbedStoreId) {
      // 只读看板连接：不挂 JOIN_STORE / 打印 / 群语音等任何员工端事件，只被动接收 KDS 专属 Room 广播
      socket.emit(SOCKET_EVENTS.READY, { kdsEmbed: true, storeId: kdsEmbedStoreId });
      return;
    }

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
          const { clientId, storeId, printerCodes } = parsed.data;
          await socket.join(printClientRoom(clientId));
          await socket.join(storeRoom(storeId));

          // 登记该客户端可处理的打印机编码（重复注册以最近一次为准）
          printClients.set(clientId, {
            socketId: socket.id,
            storeId,
            printerCodes: printerCodes ?? [],
          });

          // 重连补发：只取本客户端声明能处理的 PENDING 任务；dispatchPending 原子置 SENT 并返回 payload。
          // 未声明 printerCodes 的老客户端传 undefined → 不过滤（兼容），但只推给注册的这台。
          const payloads = await withIdentity(
            {
              userId: identity.userId,
              storeId: identity.storeId,
              orgUnitId: identity.orgUnitId,
              roles: identity.roles,
            },
            () => dispatchPending(storeId, printerCodes),
          );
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

    /**
     * 门店群语音对讲：鉴权口径与 HTTP 发消息一致（复用 resolveStoreChatSender）；
     * 只做格式/大小校验并瞬时广播给同店其他在线连接，不写数据库、不落文件存储。
     * 发送者当前连接不重复收包，由 ack 返回服务端生成的消息 id/时间用于替换乐观气泡。
     */
    socket.on(
      SOCKET_CLIENT_EVENTS.STORE_CHAT_VOICE_SEND,
      (raw: unknown, ack?: (result: StoreChatVoiceSendAck) => void) => {
        safeAsync(SOCKET_CLIENT_EVENTS.STORE_CHAT_VOICE_SEND, async () => {
          const parsed = sendStoreChatVoiceSchema.safeParse(raw);
          if (!parsed.success) {
            ack?.({
              ok: false,
              error: parsed.error.issues[0]?.message ?? "语音消息格式无效",
            });
            return;
          }
          const input = parsed.data;
          try {
            const sender = await withIdentity(
              {
                userId: identity.userId,
                storeId: identity.storeId,
                orgUnitId: identity.orgUnitId,
                roles: identity.roles,
              },
              () => resolveStoreChatSender(input.storeId),
            );
            if (env.STORE_CHAT_RATE_LIMIT_ENABLED) {
              const voiceSubject = `${identity.userId}:${input.storeId}`;
              const minute = await consumeRateLimit(
                "store-chat-voice-minute",
                voiceSubject,
                env.STORE_CHAT_VOICE_LIMIT_PER_MINUTE,
                60_000,
              );
              if (!minute.allowed) {
                ack?.({
                  ok: false,
                  error: `语音发送太频繁，请 ${minute.retryAfterSec} 秒后再试`,
                });
                return;
              }
              const burst = await consumeRateLimit(
                "store-chat-voice-burst",
                voiceSubject,
                Math.max(2, Math.ceil(env.STORE_CHAT_VOICE_LIMIT_PER_MINUTE / 3)),
                10_000,
              );
              if (!burst.allowed) {
                ack?.({
                  ok: false,
                  error: `语音发送太快，请 ${burst.retryAfterSec} 秒后再试`,
                });
                return;
              }
            }
            const id = `voice-${randomUUID()}`;
            const createdAt = new Date().toISOString();
            const voiceMessage = {
              id,
              storeId: input.storeId,
              senderId: sender.userId,
              senderName: sender.senderName,
              senderRoles: sender.senderRoles,
              clientMsgId: input.clientMsgId,
              createdAt,
              durationMs: input.durationMs,
              mimeType: input.mimeType,
              audioBase64: input.audioBase64,
            };
            // socket.to(room) 排除当前连接；同账号另一台在线设备仍会收到（多端同步这是期望行为）
            socket.to(storeRoom(input.storeId)).emit(SOCKET_EVENTS.STORE_CHAT_VOICE, voiceMessage);
            ack?.({ ok: true, id, createdAt });
          } catch (err) {
            if (!(err instanceof BusinessError)) {
              pinoLogger.error({ err }, "store chat voice send failed");
            }
            ack?.({
              ok: false,
              error: err instanceof BusinessError ? err.message : "语音发送失败，请稍后重试",
            });
          }
        });
      },
    );

    // 断连清理：离线客户端不得再被选为下发目标，否则任务发给无人接收的机器卡在 SENT
    socket.on("disconnect", () => unregisterBySocket(socket.id));

    socket.emit(SOCKET_EVENTS.READY, { storeIds: identity.storeIds });
  });

  pinoLogger.info("Socket.IO gateway initialized");
  return io;
}

/**
 * 向某门店 Room 推送事件。网关未初始化（如测试直接 createApp 不起 server）时静默忽略，
 * 保证 service 层无需感知传输层是否存在。
 */
export function emitToStore(storeId: string, event: string, payload: unknown): void {
  if (!io) return;
  io.to(storeRoom(storeId)).emit(event, payload);
}

/**
 * 向门店员工 Room + KDS 只读专属 Room 同时广播（Socket.IO 自动按连接去重）。
 * 仅用于 KDS 工单/配置事件：内嵌看板连接不在员工 Room，自然不会收到群语音/打印提示等无关广播。
 */
export function emitToKdsStore(storeId: string, event: string, payload: unknown): void {
  if (!io) return;
  io.to(storeRoom(storeId)).to(kdsStoreRoom(storeId)).emit(event, payload);
}

/** 向某个桌会话的全体顾客推送事件（购物车/订单/会话状态） */
export function emitToConsumerSession(sessionId: string, event: string, payload: unknown): void {
  if (!io) return;
  io.to(consumerSessionRoom(sessionId)).emit(event, payload);
}

/** 向某门店的顾客房间推送公开只读事件（菜单变更） */
export function emitToConsumerStore(storeId: string, event: string, payload: unknown): void {
  if (!io) return;
  io.to(consumerStoreRoom(storeId)).emit(event, payload);
}

/** 向某条门店咨询线程的顾客推送新消息（只投递到本人线程 Room） */
export function emitToConsumerInquiry(threadId: string, event: string, payload: unknown): void {
  if (!io) return;
  io.to(consumerInquiryRoom(threadId)).emit(event, payload);
}

/** 向门店员工 Room 推送「顾客自助新下单」提醒（desktop 响铃/刷新） */
export function emitConsumerOrderCreatedToStaff(
  storeId: string,
  payload: ConsumerOrderCreatedEventPayload,
): void {
  if (!io) return;
  io.to(storeRoom(storeId)).emit(SOCKET_EVENTS.CONSUMER_ORDER_CREATED, payload);
}

/** 菜单变更通知（员工改价/沽清/上下架后调用；节流由调用方或前端失效兜底） */
export function emitConsumerMenuChanged(storeId: string): void {
  if (!io) return;
  io.to(consumerStoreRoom(storeId)).emit(SOCKET_EVENTS.CONSUMER_MENU_CHANGED, {
    storeId,
    at: new Date().toISOString(),
  });
}

/**
 * 门店公开配置变更通知（管理端改主题/模板/公告/开关或基础资料后调用）。
 * 同一门店 Room 内所有平台的顾客壳（H5/微信/支付宝/抖音小程序）都会同步失效 session/menu/cart。
 */
export function emitConsumerStoreUpdated(storeId: string): void {
  if (!io) return;
  io.to(consumerStoreRoom(storeId)).emit(SOCKET_EVENTS.CONSUMER_STORE_UPDATED, {
    storeId,
    at: new Date().toISOString(),
  });
}

/**
 * 后厨大屏配置变更（店长在收银台改轮换/显示设置后调用）→ 本店员工 Room。
 * 大屏壳体收到后重取 GET /kds/config 并即时套用新节奏，无需刷新页面。
 */
export function emitKdsConfigChanged(storeId: string): void {
  if (!io) return;
  emitToKdsStore(storeId, SOCKET_EVENTS.KDS_CONFIG_CHANGED, {
    storeId,
    at: new Date().toISOString(),
  });
}

/**
 * 新任务/补打任务的实时下发。
 * 只把「本店在线客户端声明可处理的打印机」对应的 PENDING 置 SENT 并精确投递：
 * - 源头过滤：dispatchPending 只取在线编码并集，无人能打的任务保持 PENDING 等重连补发；
 * - 精确路由：每个 payload 只发给声明了该 printerCode 的一台客户端（printClientRoom），
 *   不再向门店 Room 广播——避免同店多机重复出纸及 FAILED/PRINTED 回执竞态。
 * 未声明 printerCodes 的老客户端不参与实时下发（仍可经 register 补发路径拿到任务）。
 */
export async function pushPendingToStore(storeId: string): Promise<number> {
  if (!io) return 0;
  try {
    let pushed = 0;
    const codes = onlinePrinterCodes(storeId);
    if (codes.length > 0) {
      const payloads = await dispatchPending(storeId, codes);
      for (const p of payloads) {
        const clientId = clientForPrinter(storeId, p.printerCode);
        if (!clientId) continue;
        io.to(printClientRoom(clientId)).emit(SOCKET_EVENTS.PRINT_TASK_DISPATCH, p);
        pushed += 1;
      }
    }
    // 多实例 / 同店多机：本进程的在线打印客户端注册表看不到其他实例上的打印桥（或只覆盖部分打印机），
    // 因此无论本地是否推过都向本店 Room 广播一条「有待打任务」提示（经 Redis Adapter 跨实例到达）。
    // 打印桥收到提示后重新 register 拉取，由持有其连接的实例在本地完成 PENDING→SENT 与精确投递。
    // 提示本身不改任务状态：没有打印桥声明能打时任务仍留在 PENDING，绝不会被误置 SENT。
    io.to(storeRoom(storeId)).emit(SOCKET_EVENTS.PRINT_TASK_HINT, { storeId });
    return pushed;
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
  const clients = adapterClients;
  io = null;
  adapterClients = null;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (clients) {
    clients.pub.disconnect();
    clients.sub.disconnect();
  }
}

/** 仅供测试：注入/复位网关实例 */
export function __setSocketForTest(instance: SocketServer | null): void {
  io = instance;
}
