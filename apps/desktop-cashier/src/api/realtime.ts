/**
 * 收银台渲染层实时通道：订阅门店级「顾客扫码新单」提醒。
 * - 与打印桥各自独立连接；渲染层只读事件 → 提示 + 失效 TanStack Query 缓存；
 * - 生产通过 VITE_API_BASE_URL 指向云端，开发期留空走同源 Vite 代理。
 */
import { io } from "socket.io-client";
import {
  SOCKET_EVENTS,
  type ConsumerOrderCreatedEventPayload,
  type ConsumerServiceRequestedEventPayload,
} from "@restaurant/shared";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");

export function subscribeConsumerOrders(
  token: string,
  handler: (payload: ConsumerOrderCreatedEventPayload) => void,
  serviceRequestHandler?: (payload: ConsumerServiceRequestedEventPayload) => void,
): () => void {
  const socket = io(API_BASE || undefined, {
    path: "/socket.io",
    auth: { token },
    withCredentials: true,
    transports: ["websocket", "polling"],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 8000,
  });
  socket.on(SOCKET_EVENTS.CONSUMER_ORDER_CREATED, (payload: ConsumerOrderCreatedEventPayload) => {
    handler(payload);
  });
  if (serviceRequestHandler) {
    socket.on(
      SOCKET_EVENTS.CONSUMER_SERVICE_REQUESTED,
      (payload: ConsumerServiceRequestedEventPayload) => {
        serviceRequestHandler(payload);
      },
    );
  }
  return () => {
    socket.removeAllListeners();
    socket.disconnect();
  };
}

/** 新单提示音（WebAudio 双音，无需额外音频资源；被浏览器策略拦截时静默） */
export function playNewOrderChime(): void {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    const now = ctx.currentTime;
    [880, 1174.66].forEach((freq, index) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + index * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.08, now + index * 0.16 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.16 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + index * 0.16);
      osc.stop(now + index * 0.16 + 0.24);
    });
    window.setTimeout(() => void ctx.close().catch(() => {}), 900);
  } catch {
    // 忽略提示音失败
  }
}
