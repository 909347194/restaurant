import Taro from "@tarojs/taro";

import {
  buildConsumerSocketUrl,
  buildEnginePongPacket,
  buildSocketIoConnectPacket,
  parseConsumerSocketFrames,
  type RealtimeAdapter,
  type RealtimeConnection,
  type RealtimeStatus,
} from "@restaurant/consumer-core";
import {
  SOCKET_EVENTS,
} from "@restaurant/shared/constants";

import { API_BASE_URL, SOCKET_URL } from "@/shared/config/env";

/**
 * 小程序实时通道适配器：用 Taro.connectSocket 直连后端 Socket.IO v4（Engine.IO v4 WebSocket 传输）。
 * - 握手：收到 Engine.IO OPEN 后发送 `40{"token"}`，服务端回 `40` 才算 connected；
 * - 心跳：回应服务端 `2` → `3`，超过 pingInterval + pingTimeout 无心跳则主动断开重连；
 * - 重连：指数退避 800ms → 5s；鉴权失败（UNAUTHORIZED）不重试，等待令牌刷新重建连接或 HTTP 401 清理凭据；
 * - 事件：只透传顾客相关事件，由 consumer-core 的 connectConsumerRealtime 翻译成缓存失效范围。
 */
const CONSUMER_EVENT_NAMES = new Set<string>([
  SOCKET_EVENTS.READY,
  SOCKET_EVENTS.CONSUMER_CART_UPDATED,
  SOCKET_EVENTS.CONSUMER_SESSION_UPDATED,
  SOCKET_EVENTS.CONSUMER_ORDER_UPDATED,
  SOCKET_EVENTS.CONSUMER_MENU_CHANGED,
  SOCKET_EVENTS.CONSUMER_STORE_UPDATED,
  // 顾客桌台聊天：新消息 / 会话关闭（白名单缺了会被静默丢弃）
  SOCKET_EVENTS.CONSUMER_CHAT_MESSAGE,
  SOCKET_EVENTS.CONSUMER_CHAT_CLOSED,
]);

const RECONNECT_BASE_MS = 800;
const RECONNECT_MAX_MS = 5_000;
const CONNECT_TIMEOUT_MS = 10_000;

function sendSafely(task: Taro.SocketTask, data: string): void {
  try {
    task.send({ data });
  } catch {
    // 发送失败由 onClose / 心跳超时触发重连
  }
}

function closeQuietly(task: Taro.SocketTask | null): void {
  if (!task) return;
  try {
    task.close({ code: 1000, reason: "client disconnect" });
  } catch {
    // 任务已关闭时忽略
  }
}

export const realtimeAdapter: RealtimeAdapter = {
  connect(token, handlers): RealtimeConnection {
    const url = SOCKET_URL || buildConsumerSocketUrl(API_BASE_URL);
    let disposed = false;
    let socketTask: Taro.SocketTask | null = null;
    let connectionSeq = 0;
    let reconnectAttempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
    let heartbeatWindowMs = 45_000;
    let lastStatus: RealtimeStatus = "disconnected";

    const report = (next: RealtimeStatus) => {
      if (disposed || lastStatus === next) return;
      lastStatus = next;
      handlers.onStatus?.(next);
    };

    const clearReconnectTimer = () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
    };
    const clearConnectTimer = () => {
      if (connectTimer) clearTimeout(connectTimer);
      connectTimer = null;
    };
    const clearHeartbeatTimer = () => {
      if (heartbeatTimer) clearTimeout(heartbeatTimer);
      heartbeatTimer = null;
    };

    const armHeartbeat = () => {
      clearHeartbeatTimer();
      heartbeatTimer = setTimeout(() => {
        heartbeatTimer = null;
        dropSocket();
        report("disconnected");
        scheduleReconnect();
      }, heartbeatWindowMs);
    };

    const dropSocket = () => {
      connectionSeq += 1;
      clearConnectTimer();
      clearHeartbeatTimer();
      const current = socketTask;
      socketTask = null;
      closeQuietly(current);
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer || !url || !token) return;
      report("reconnecting");
      const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** reconnectAttempt);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void openSocket();
      }, delay);
    };

    const handleClosed = (seq: number) => {
      if (disposed || seq !== connectionSeq) return;
      connectionSeq += 1;
      socketTask = null;
      clearConnectTimer();
      clearHeartbeatTimer();
      report("disconnected");
      scheduleReconnect();
    };

    const openSocket = async () => {
      if (disposed) return;
      if (!url || !token) {
        report("disconnected");
        return;
      }
      clearReconnectTimer();
      clearConnectTimer();
      clearHeartbeatTimer();

      const seq = ++connectionSeq;
      connectTimer = setTimeout(() => {
        if (disposed || seq !== connectionSeq) return;
        dropSocket();
        report("disconnected");
        scheduleReconnect();
      }, CONNECT_TIMEOUT_MS);

      try {
        const task = await Taro.connectSocket({ url });
        if (disposed || seq !== connectionSeq) {
          closeQuietly(task);
          return;
        }
        socketTask = task;

        task.onMessage((res) => {
          if (disposed || seq !== connectionSeq) return;
          if (typeof res.data !== "string") return;
          for (const frame of parseConsumerSocketFrames(res.data)) {
            switch (frame.kind) {
              case "open":
                heartbeatWindowMs = frame.pingInterval + frame.pingTimeout;
                armHeartbeat();
                sendSafely(task, buildSocketIoConnectPacket(token));
                break;
              case "ping":
                armHeartbeat();
                sendSafely(task, buildEnginePongPacket(frame.payload));
                break;
              case "connect":
                clearConnectTimer();
                reconnectAttempt = 0;
                armHeartbeat();
                report("connected");
                break;
              case "event":
                if (CONSUMER_EVENT_NAMES.has(frame.event)) {
                  handlers.onEvent(frame.event, frame.payload);
                }
                break;
              case "connect_error":
                dropSocket();
                report("disconnected");
                // 令牌无效/过期时重试无意义，避免后台持续握手刷请求；令牌更新会由 Hook 以新 token 重建连接
                if (!/UNAUTHORIZED/i.test(frame.message)) scheduleReconnect();
                break;
              case "disconnect":
                dropSocket();
                report("disconnected");
                scheduleReconnect();
                break;
              default:
                break;
            }
          }
        });
        task.onClose(() => handleClosed(seq));
        task.onError(() => handleClosed(seq));
      } catch {
        if (disposed || seq !== connectionSeq) return;
        clearConnectTimer();
        connectionSeq += 1;
        socketTask = null;
        report("disconnected");
        scheduleReconnect();
      }
    };

    if (!url || !token) {
      report("disconnected");
    } else {
      void openSocket();
    }

    return {
      disconnect() {
        disposed = true;
        connectionSeq += 1;
        clearReconnectTimer();
        clearConnectTimer();
        clearHeartbeatTimer();
        const current = socketTask;
        socketTask = null;
        closeQuietly(current);
      },
    };
  },
};
