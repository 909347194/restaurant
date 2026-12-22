import { useEffect, useRef, useState } from "react";

import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import {
  connectConsumerRealtime,
  consumerQueryKeys,
  consumerRealtimeNotice,
  type ConsumerRealtimeScope,
  type RealtimeConnection,
  type RealtimeStatus,
} from "@restaurant/consumer-core";
import type {
  ConsumerChatClosedEventPayload,
  ConsumerChatMessageEventPayload,
} from "@restaurant/shared/constants";

import { realtimeAdapter } from "@/platform";
import { toast } from "@/shared/lib/toast";

/**
 * 当前桌会话实时通道（引用计数共享连接）：
 * - 事件 → 按 consumer-core 的 mapRealtimeEvent 失效对应 query（菜单变化同时失效 menu + cart）；
 * - 每次 connected（含首次连接与断线重连）都全量失效当前会话 query，覆盖首次连接竞态与断线期间漏掉的事件；
 * - 小程序页面栈中 menu / cart / orders / chat 等页面同时存活时共用同一条 WebSocket（按 sessionId+token 去重），
 *   最后一个页面卸载才真正断开，避免同桌同设备并发多条连接；
 * - 桌台聊天事件（consumer:chat:message / closed）不进 mapRealtimeEvent，通过共享连接的 chatListeners
 *   分发给订阅页面（喂给 consumer-core 的聊天控制器），并由页面在 `connected` 时补拉一次状态；
 * - 依赖 token 变化自动重建连接，页面卸载或凭据清空自动断开；
 * - 实时不可用（未配置地址、握手失败、断线重连中）时由页面已有的轮询与 onShow 刷新兜底。
 */
export type SessionRealtimeEvent =
  | { type: "connected" }
  | { type: "chat-message"; payload: ConsumerChatMessageEventPayload }
  | { type: "chat-closed"; payload: ConsumerChatClosedEventPayload };

type ChatEventListener = (event: SessionRealtimeEvent) => void;

interface SharedRealtimeEntry {
  connection: RealtimeConnection;
  status: RealtimeStatus;
  listeners: Set<(status: RealtimeStatus) => void>;
  /** 聊天事件订阅者（菜单/购物车等页面不订阅，只有聊天相关页面注册） */
  chatListeners: Set<ChatEventListener>;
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
    chatListeners: new Set(),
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
        // 重连后通知聊天订阅者补拉状态/最新一页（断线期间漏掉的员工回复）
        for (const chatListener of [...entry.chatListeners]) chatListener({ type: "connected" });
      }
    },
    onChatMessage(payload) {
      for (const chatListener of [...entry.chatListeners]) {
        chatListener({ type: "chat-message", payload });
      }
    },
    onChatClosed(payload) {
      for (const chatListener of [...entry.chatListeners]) {
        chatListener({ type: "chat-closed", payload });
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
  onEvent?: ChatEventListener,
): RealtimeStatus {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>("disconnected");
  // 回调放 ref：调用方每次渲染传新闭包不会导致连接重建
  const onEventRef = useRef<ChatEventListener | undefined>(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (!sessionId || !token) {
      setStatus("disconnected");
      return;
    }

    const { key, entry } = acquireEntry(sessionId, token, ownGuestId ?? null, queryClient);
    const listener = (next: RealtimeStatus) => setStatus(next);
    entry.listeners.add(listener);
    const chatListener: ChatEventListener = (event) => onEventRef.current?.(event);
    entry.chatListeners.add(chatListener);
    setStatus(entry.status);

    return () => {
      entry.listeners.delete(listener);
      entry.chatListeners.delete(chatListener);
      releaseEntry(key, entry);
    };
  }, [sessionId, token, ownGuestId, queryClient]);

  return status;
}