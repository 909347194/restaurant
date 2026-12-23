import { io, type Socket } from "socket.io-client";
import { env, logger } from "../config/env";
import { peekAccessToken } from "../auth/token-store";

/**
 * 实时通道（Socket.IO）基础设施。
 *
 * 与服务端契约（packages/shared/constants/socket.ts）保持三点一致：
 * 1. 握手用 access token 鉴权，服务端按身份把连接加入对应 Room，客户端不自己声明门店；
 * 2. 令牌会过期，但连接不会自己续期——重连时通过 auth 回调重新取最新令牌，
 *    所以这里传的是函数而不是字符串；
 * 3. 断线重连由 socket.io 自己负责（指数退避），业务层只订阅事件，不写重连逻辑。
 *
 * App 端目前只用到「门店 Room」的广播（顾客自助下单提醒、KDS 变更）；
 * 顾客点单模式在 App 内由 WebView 承载（web-consumer H5），其游客实时通道在 WebView 内部建立，
 * 与这里的员工连接不是同一条（游客令牌，权限面更小，物理隔离）。
 */
export type RealtimeStatus = "connected" | "disconnected" | "reconnecting";

export interface StaffSocketHandlers {
  onStatus?: (status: RealtimeStatus) => void;
  /** 服务端推送的任意事件；事件名与 payload 见 SOCKET_EVENTS */
  onEvent?: (event: string, payload: unknown) => void;
}

let socket: Socket | null = null;

/**
 * 多订阅支持：首页群聊、顾客接待实时桥等多个模块共享同一条员工 Socket。
 * 以前任一调用方 cleanup 会 removeAllListeners + disconnect，导致另一个模块静默失联；
 * 现在按引用计数管理：每个 connect 只注册自己的 handler，全部退订后才真正断开。
 */
const subscribers = new Set<StaffSocketHandlers>();
let connectionStatus: RealtimeStatus = "disconnected";
/** 连接状态的全局只读订阅（页面据此决定是否保留轮询兜底），与业务订阅分开 */
const statusListeners = new Set<(status: RealtimeStatus) => void>();

/** 当前连接状态快照（供 useSyncExternalStore 同步读取，不触发 IO） */
export function peekRealtimeStatus(): RealtimeStatus {
  return connectionStatus;
}

/** 订阅连接状态变化；返回退订函数 */
export function subscribeRealtimeStatus(listener: (status: RealtimeStatus) => void): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

function broadcastStatus(next: RealtimeStatus): void {
  if (connectionStatus === next) return;
  connectionStatus = next;
  for (const handlers of [...subscribers]) {
    handlers.onStatus?.(next);
  }
  for (const listener of [...statusListeners]) listener(next);
}

function broadcastEvent(event: string, payload: unknown): void {
  for (const handlers of [...subscribers]) {
    handlers.onEvent?.(event, payload);
  }
}

function createSocket(): Socket {
  const instance = io(env.socketUrl, {
    transports: ["websocket"],
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1_000,
    reconnectionDelayMax: 10_000,
    timeout: 10_000,
    auth: (cb) => cb({ token: peekAccessToken() }),
  });

  instance.on("connect", () => {
    logger.debug("实时通道已连接", instance.id);
    broadcastStatus("connected");
  });

  instance.on("disconnect", (reason) => {
    logger.debug("实时通道断开", reason);
    broadcastStatus(reason === "io client disconnect" ? "disconnected" : "reconnecting");
  });

  instance.on("connect_error", (error: Error) => {
    logger.warn("实时通道连接失败", error.message);
    broadcastStatus("reconnecting");
  });

  instance.onAny((event: string, payload: unknown) => {
    broadcastEvent(event, payload);
  });

  socket = instance;
  return instance;
}

function teardownSocket(): void {
  socket?.removeAllListeners();
  socket?.disconnect();
  socket = null;
  broadcastStatus("disconnected");
}

export function connectStaffSocket(handlers: StaffSocketHandlers = {}): () => void {
  const existed = socket !== null;
  subscribers.add(handlers);
  const current = socket ?? createSocket();

  if (existed) {
    // 已有连接时同步当前状态；首次创建不主动回调，保留调用方「连接中」初始态直到真实事件到达
    handlers.onStatus?.(current.connected ? "connected" : connectionStatus);
  }

  return () => {
    subscribers.delete(handlers);
    if (subscribers.size === 0) teardownSocket();
  };
}

export function disconnectStaffSocket(): void {
  subscribers.clear();
  teardownSocket();
}

/**
 * 带 ack 的一次性发送（目前用于门店群语音对讲）：
 * - 未连接时立即拒绝，调用方回滚乐观气泡并提示重试；
 * - 使用 socket.timeout 自带超时 ack，同时加本地兜底计时器，避免服务端不 ack 时 Promise 永久悬挂。
 */
export function emitStaffSocketWithAck<T>(
  event: string,
  payload: unknown,
  timeoutMs = 8_000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!socket || !socket.connected) {
      reject(new Error("实时通道未连接，请稍后重试"));
      return;
    }
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new Error("发送超时，请重试")));
    }, timeoutMs);
    socket.timeout(timeoutMs).emit(event, payload, (err: Error | null, response: T) => {
      finish(() => {
        if (err) reject(new Error("发送超时，请重试"));
        else resolve(response);
      });
    });
  });
}
