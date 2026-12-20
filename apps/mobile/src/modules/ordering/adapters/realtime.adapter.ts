import { io } from "socket.io-client";
import { SOCKET_EVENTS } from "@restaurant/shared";
import type { RealtimeAdapter, RealtimeConnection, RealtimeStatus } from "@restaurant/consumer-core";

import { env } from "@/src/core/config/env";

/**
 * 顾客实时通道适配器（RN 版）。
 *
 * 与 web-consumer 的实现保持同一份契约：
 * - 游客令牌走 handshake.auth.token（服务端 verifyGuestToken 校验并加入桌会话 Room）；
 * - 只订阅顾客可见的 5 个事件，不监听任何员工/KDS 事件（权限面更小）；
 * - 重连由 socket.io 负责，这里只把状态透传给壳层。
 *
 * RN 与 H5 的唯一差异是必须显式给服务端地址（H5 是同源）。
 */
const CONSUMER_EVENTS = [
  SOCKET_EVENTS.READY,
  SOCKET_EVENTS.CONSUMER_CART_UPDATED,
  SOCKET_EVENTS.CONSUMER_SESSION_UPDATED,
  SOCKET_EVENTS.CONSUMER_ORDER_UPDATED,
  SOCKET_EVENTS.CONSUMER_MENU_CHANGED,
] as const;

export const consumerRealtimeAdapter: RealtimeAdapter = {
  connect(token, handlers): RealtimeConnection {
    const socket = io(env.socketUrl, {
      path: "/socket.io",
      auth: { token },
      transports: ["websocket"],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 800,
      reconnectionDelayMax: 5_000,
    });

    const report = (status: RealtimeStatus): void => handlers.onStatus?.(status);

    socket.on("connect", () => report("connected"));
    socket.on("disconnect", () => report("disconnected"));
    socket.io.on("reconnect_attempt", () => report("reconnecting"));
    socket.on("connect_error", () => report("reconnecting"));

    for (const event of CONSUMER_EVENTS) {
      socket.on(event, (payload: unknown) => handlers.onEvent(event, payload));
    }

    return {
      disconnect() {
        socket.removeAllListeners();
        socket.disconnect();
      },
    };
  },
};
