import { useEffect, useState } from "react";

import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import {
  connectConsumerRealtime,
  consumerQueryKeys,
  consumerRealtimeNotice,
  type ConsumerRealtimeScope,
  type RealtimeConnection,
  type RealtimeStatus,
} from "@restaurant/consumer-core";

import { realtimeAdapter } from "@/platform";
import { toast } from "@/shared/lib/toast";

/**
 * 当前桌会话实时通道（引用计数共享连接）：
 * - 事件 → 按 consumer-core 的 mapRealtimeEvent 失效对应 query（菜单变化同时失效 menu + cart）；
 * - 每次 connected（含首次连接与断线重连）都全量失效当前会话 query，覆盖首次连接竞态与断线期间漏掉的事件；
 * - 小程序页面栈中 menu / cart / orders 等页面同时存活时共用同一条 WebSocket（按 sessionId+token 去重），
 *   最后一个页面卸载才真正断开，避免同桌同设备并发多条连接；
 * - 依赖 token 变化自动重建连接，页面卸载或凭据清空自动断开；
 * - 实时不可用（未配置地址、握手失败、断线重连中）时由页面已有的轮询与 onShow 刷新兜底。
 */
interface SharedRealtimeEntry {
  connection: RealtimeConnection;
  status: RealtimeStatus;
  listeners: Set<(status: RealtimeStatus) => void>;
  refs: number;
  ownGuestId: string | null;
}

const sharedEntries = new Map<string, SharedRealtimeEntry>();

function realtimeKey(sessionId: string, token: string): string {
  return `${sessionId}\u0000${token}`;
}

function invalidateScopes(
  queryClient: QueryClient,
  sessionId: string,
  scopes: ConsumerRealtimeScope[],
): void {
  for (const scope of scopes) {
    const queryKey =
      scope === "menu"
        ? consumerQueryKeys.menu(sessionId)
        : scope === "cart"
          ? consumerQueryKeys.cart(sessionId)
          : consumerQueryKeys.session(sessionId);
    void queryClient.invalidateQueries({ queryKey });
  }
}

function acquireEntry(
  sessionId: string,
  token: string,
  ownGuestId: string | null,
  queryClient: QueryClient,
): { key: string; entry: SharedRealtimeEntry } {
  const key = realtimeKey(sessionId, token);
  const existing = sharedEntries.get(key);
  if (existing) {
    if (ownGuestId) existing.ownGuestId = ownGuestId;
    existing.refs += 1;
    return { key, entry: existing };
  }

  const entry: SharedRealtimeEntry = {
    // 先占位，connect 的回调里只会在连接建立后同步/异步触发
    connection: null as unknown as RealtimeConnection,
    status: "disconnected",
    listeners: new Set(),
    refs: 1,
    ownGuestId,
  };
  entry.connection = connectConsumerRealtime(realtimeAdapter, token, {
    onInvalidate(scopes, event, payload) {
      invalidateScopes(queryClient, sessionId, scopes);
      const notice = consumerRealtimeNotice(event, payload, entry.ownGuestId);
      if (notice) toast(notice);
    },
    onStatus(next) {
      entry.status = next;
      for (const listener of [...entry.listeners]) listener(next);
      if (next === "connected") {
        void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.all(sessionId) });
      }
    },
  });
  sharedEntries.set(key, entry);
  return { key, entry };
}

function releaseEntry(key: string, entry: SharedRealtimeEntry): void {
  entry.refs -= 1;
  if (entry.refs > 0) return;
  entry.connection.disconnect();
  sharedEntries.delete(key);
}

export function useSessionRealtime(
  sessionId: string,
  token: string,
  ownGuestId?: string | null,
): RealtimeStatus {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>("disconnected");

  useEffect(() => {
    if (!sessionId || !token) {
      setStatus("disconnected");
      return;
    }

    const { key, entry } = acquireEntry(sessionId, token, ownGuestId ?? null, queryClient);
    const listener = (next: RealtimeStatus) => setStatus(next);
    entry.listeners.add(listener);
    setStatus(entry.status);

    return () => {
      entry.listeners.delete(listener);
      releaseEntry(key, entry);
    };
  }, [sessionId, token, ownGuestId, queryClient]);

  return status;
}
