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

export function connectStaffSocket(handlers: StaffSocketHandlers = {}): () => void {
  if (socket?.connected) {
    handlers.onStatus?.("connected");
    return () => undefined;
  }

  socket = io(env.socketUrl, {
    transports: ["websocket"],
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1_000,
    reconnectionDelayMax: 10_000,
    timeout: 10_000,
    auth: (cb) => cb({ token: peekAccessToken() }),
  });

  socket.on("connect", () => {
    logger.debug("实时通道已连接", socket?.id);
    handlers.onStatus?.("connected");
  });

  socket.on("disconnect", (reason) => {
    logger.debug("实时通道断开", reason);
    handlers.onStatus?.(reason === "io client disconnect" ? "disconnected" : "reconnecting");
  });

  socket.on("connect_error", (error: Error) => {
    logger.warn("实时通道连接失败", error.message);
    handlers.onStatus?.("reconnecting");
  });

  socket.onAny((event: string, payload: unknown) => {
    handlers.onEvent?.(event, payload);
  });

  return () => {
    socket?.removeAllListeners();
    socket?.disconnect();
    socket = null;
  };
}

export function disconnectStaffSocket(): void {
  socket?.removeAllListeners();
  socket?.disconnect();
  socket = null;
}
