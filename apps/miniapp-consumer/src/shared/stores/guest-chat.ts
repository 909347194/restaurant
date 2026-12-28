import Taro from "@tarojs/taro";
import { create } from "zustand";

import {
  createGuestChatController,
  type GuestChatController,
  type GuestChatSnapshot,
} from "@restaurant/consumer-core";

import { storageAdapter } from "@/platform/storage";

import { consumerApi } from "@/shared/api";
import { useGuestStore } from "@/shared/stores/guest";

/**
 * 小程序顾客桌台聊天壳层 store（与 H5 的 stores/guest-chat.ts 同构）：
 * - 控制器和状态机都在 @restaurant/consumer-core，这里只按 sessionId 持有控制器、桥接 zustand 快照；
 * - 控制器不放 zustand state（非序列化对象），放模块级 Map，state 只保留快照；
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
  online: true,
  queuedCount: 0,
};

let networkBound = false;

/** 小程序网络监听（全局只注册一次）：上报控制器；恢复联网时自动补发 outbox 并补拉最新 */
function bindNetworkMonitor(): void {
  if (networkBound) return;
  networkBound = true;
  const apply = (isOnline: boolean): void => {
    for (const controller of controllers.values()) {
      void controller.setOnline(isOnline);
      // 补发与补拉互不阻塞：即使补发请求卡在超时，也要尽快拉回断网期间漏掉的回复
      if (isOnline) {
        const snap = controller.getSnapshot();
        if (snap.phase === "ready" && !snap.closed) {
          void controller.refreshState();
        }
      }
    }
  };
  Taro.getNetworkType({
    success: (res) => apply(res.networkType !== "none"),
    fail: () => undefined,
  });
  Taro.onNetworkStatusChange((res) => apply(res.isConnected));
}

const controllers = new Map<string, GuestChatController>();

export interface GuestChatStoreState {
  snapshots: Record<string, GuestChatSnapshot>;
  ensure: (sessionId: string) => GuestChatController;
  getController: (sessionId: string) => GuestChatController | undefined;
  /** 登记外部控制器（门店咨询页复用同一气泡/图片缓存） */
  registerController: (sessionId: string, controller: GuestChatController) => void;
  dispose: (sessionId: string) => void;
}

export const useGuestChatStore = create<GuestChatStoreState>((set) => ({
  snapshots: {},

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
    bindNetworkMonitor();
    return controller;
  },

  getController(sessionId) {
    return controllers.get(sessionId);
  },

  registerController(sessionId, controller) {
    controller.subscribe(() => {
      set((state) => ({
        snapshots: { ...state.snapshots, [sessionId]: controller.getSnapshot() },
      }));
    });
    controllers.set(sessionId, controller);
    set((state) => ({ snapshots: { ...state.snapshots, [sessionId]: controller.getSnapshot() } }));
    bindNetworkMonitor();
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
