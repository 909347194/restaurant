import { create } from "zustand";

import {
  createGuestChatController,
  guestChatPreview,
  latestStaffReply,
  type GuestChatController,
  type GuestChatSnapshot,
} from "@restaurant/consumer-core";

import { storageAdapter } from "@/platform/storage";

import { consumerApi } from "@/shared/api";
import { useGuestStore } from "@/shared/stores/guest";

/**
 * 小程序顾客桌台聊天壳层 store（与 H5 的 stores/guest-chat.ts 同构）：
 * - 控制器和状态机都在 @restaurant/consumer-core，这里只按 sessionId 持有控制器、桥接 zustand 快照；
 * - 控制器不放 zustand state（非序列化对象），放模块级 Map，state 只保留快照与呼叫冷却时间；
 * - 多个页面（menu / cart / orders / chat）共享同一个控制器，不随单个页面卸载销毁；
 *   凭据被清除时由页面调用 dispose(sessionId) 释放（含图片资源）。
 */
const EMPTY_SNAPSHOT: GuestChatSnapshot = {
  phase: "idle",
  enabled: null,
  state: null,
  bubbles: [],
  hasMore: false,
  loadingOlder: false,
  closed: false,
  error: null,
  lastSeenAt: null,
  unreadCount: 0,
};

const CALL_STORAGE_PREFIX = "consumer_service_call:";
/** 与服务端 30 秒去重对齐：成功呼叫后本机也进入冷却，避免连点 */
export const SERVICE_CALL_COOLDOWN_MS = 30_000;

const controllers = new Map<string, GuestChatController>();

export interface GuestChatStoreState {
  snapshots: Record<string, GuestChatSnapshot>;
  calledAt: Record<string, number>;
  ensure: (sessionId: string) => GuestChatController;
  getController: (sessionId: string) => GuestChatController | undefined;
  dispose: (sessionId: string) => void;
  calledAtFor: (sessionId: string) => number;
  markServiceCalled: (sessionId: string, at?: number) => void;
}

function readStoredCallAt(sessionId: string): number {
  const raw = storageAdapter.getItem(`${CALL_STORAGE_PREFIX}${sessionId}`);
  const value = raw ? Number(raw) : 0;
  return Number.isFinite(value) ? value : 0;
}

export const useGuestChatStore = create<GuestChatStoreState>((set, get) => ({
  snapshots: {},
  calledAt: {},

  ensure(sessionId) {
    const existing = controllers.get(sessionId);
    if (existing) return existing;
    const controller = createGuestChatController({
      api: consumerApi,
      storage: storageAdapter,
      // 每次请求现取令牌：凭证刷新后无需重建控制器
      getToken: () => useGuestStore.getState().credentials[sessionId]?.sessionToken ?? null,
      sessionId,
    });
    controller.subscribe(() => {
      set((state) => ({
        snapshots: { ...state.snapshots, [sessionId]: controller.getSnapshot() },
      }));
    });
    controllers.set(sessionId, controller);
    set((state) => ({ snapshots: { ...state.snapshots, [sessionId]: controller.getSnapshot() } }));
    return controller;
  },

  getController(sessionId) {
    return controllers.get(sessionId);
  },

  dispose(sessionId) {
    controllers.get(sessionId)?.dispose();
    controllers.delete(sessionId);
    set((state) => {
      const snapshots = { ...state.snapshots };
      delete snapshots[sessionId];
      return { snapshots };
    });
  },

  calledAtFor(sessionId) {
    const known = get().calledAt[sessionId];
    if (known !== undefined) return known;
    const stored = readStoredCallAt(sessionId);
    set((state) => ({ calledAt: { ...state.calledAt, [sessionId]: stored } }));
    return stored;
  },

  markServiceCalled(sessionId, at = Date.now()) {
    storageAdapter.setItem(`${CALL_STORAGE_PREFIX}${sessionId}`, String(at));
    set((state) => ({ calledAt: { ...state.calledAt, [sessionId]: at } }));
  },
}));

export function selectGuestChatSnapshot(
  state: GuestChatStoreState,
  sessionId: string,
): GuestChatSnapshot {
  return state.snapshots[sessionId] ?? EMPTY_SNAPSHOT;
}

/** 服务入口未读角标：能力未开通或会话已结束时为 0 */
export function guestChatBadgeCount(snapshot: GuestChatSnapshot): number {
  if (snapshot.enabled === false || snapshot.closed) return 0;
  return snapshot.unreadCount;
}

/** 服务面板「发消息给门店」副标题：最新一条员工回复摘要 */
export function guestChatLatestReplyText(snapshot: GuestChatSnapshot): string {
  const reply = latestStaffReply(snapshot.bubbles);
  return reply ? guestChatPreview(reply) : "";
}