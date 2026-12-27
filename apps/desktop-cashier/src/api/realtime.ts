/**
 * 门店端渲染层实时通道：单连接订阅门店级只读事件。
 * - 顾客扫码新单 → 提醒 + 失效缓存；
 * - 日结锁定/反结 → 前厅同步常驻横幅与写入口前置拦截；
 * - 采购审核入库 → 门店采购建单端收到回音。
 * - 与打印桥各自独立连接；生产通过 VITE_API_BASE_URL 指向云端，开发期留空走同源 Vite 代理。
 */
import { io } from "socket.io-client";
import {
  SOCKET_CLIENT_EVENTS,
  SOCKET_EVENTS,
  type ConsumerOrderCreatedEventPayload,
  type PurchaseApprovedEventPayload,
  type SettlementLockChangedEventPayload,
} from "@restaurant/shared";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");

export interface StoreRealtimeHandlers {
  onConsumerOrderCreated?: (payload: ConsumerOrderCreatedEventPayload) => void;
  onSettlementLockChanged?: (payload: SettlementLockChangedEventPayload) => void;
  onPurchaseApproved?: (payload: PurchaseApprovedEventPayload) => void;
}

export function subscribeStoreRealtime(
  token: string,
  handlers: StoreRealtimeHandlers,
  /** 当前门店：单店账号进连已自动加入本店 Room；跨店账号需显式 JOIN_STORE（服务端二次校验范围） */
  storeId?: string,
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
  if (storeId) {
    // 握手完成（含每次重连）后订阅当前门店 Room；切店由调用方重建连接
    socket.on(SOCKET_EVENTS.READY, () => {
      socket.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId });
    });
  }
  if (handlers.onConsumerOrderCreated) {
    socket.on(SOCKET_EVENTS.CONSUMER_ORDER_CREATED, (payload: ConsumerOrderCreatedEventPayload) => {
      handlers.onConsumerOrderCreated?.(payload);
    });
  }
  if (handlers.onSettlementLockChanged) {
    socket.on(SOCKET_EVENTS.SETTLEMENT_LOCK_CHANGED, (payload: SettlementLockChangedEventPayload) => {
      handlers.onSettlementLockChanged?.(payload);
    });
  }
  if (handlers.onPurchaseApproved) {
    socket.on(SOCKET_EVENTS.PURCHASE_APPROVED, (payload: PurchaseApprovedEventPayload) => {
      handlers.onPurchaseApproved?.(payload);
    });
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
