import { useEffect, useRef } from "react";
import { usePathname } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";

import { connectStaffSocket } from "@/src/core/realtime/socket";
import { newMessageTap } from "@/src/modules/notification/lib/feedback";
import { guestChatKeys } from "../api";
import { useGuestChatScope } from "../hooks/use-guest-chat";
import {
  applyGuestChatMessageToOverview,
  markGuestChatMessagesClosed,
  normalizeGuestChatMessage,
  removeGuestChatThreadFromOverview,
  upsertGuestChatMessage,
} from "../lib/format";
import {
  GUEST_CHAT_SOCKET_EVENTS,
  type GuestChatClosedEventPayload,
  type GuestChatMessageEventPayload,
  type GuestChatMessagesPage,
  type GuestChatOverview,
} from "../types";

/**
 * 顾客聊天全局实时桥（挂在已登录区布局，仅本店员工生效）。
 *
 * 与员工群 `store:chat:message` 完全分开处理：
 * - 收 `store:guest-chat:message`：更新该桌消息缓存 + overview（未读/待回复/排序）；
 * - 收 `store:guest-chat:closed`：移除活跃线程 + 标记已打开对话页为已结束；
 * - 断线重连后 invalidate 顾客聊天全部缓存，按服务端补拉兜底。
 */
export function GuestChatRealtimeBridge() {
  const { enabled, storeId } = useGuestChatScope();
  const queryClient = useQueryClient();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  const seenKeysRef = useRef<Set<string>>(new Set());
  const wasDisconnectedRef = useRef(false);
  const lastHapticAtRef = useRef(0);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    if (!enabled || !storeId) return;

    const disconnect = connectStaffSocket({
      onStatus: (status) => {
        if (status === "connected") {
          if (wasDisconnectedRef.current) {
            wasDisconnectedRef.current = false;
            void queryClient.invalidateQueries({ queryKey: guestChatKeys.all });
          }
        } else {
          wasDisconnectedRef.current = true;
        }
      },
      onEvent: (event, payload) => {
        if (event === GUEST_CHAT_SOCKET_EVENTS.MESSAGE) {
          const data = payload as GuestChatMessageEventPayload | null;
          if (!data || (data.storeId && data.storeId !== storeId)) return;
          const rawMessage = data.message;
          if (!rawMessage) return;
          const sessionId =
            typeof data.sessionId === "string" && data.sessionId
              ? data.sessionId
              : rawMessage.sessionId;
          if (!sessionId) return;
          const message = normalizeGuestChatMessage(rawMessage, { sessionId });
          if (!message.id && !message.clientMsgId) return;

          // Socket 重发/多路径到达去重（避免同一条顾客消息重复 +1 未读）
          const dedupeKey = message.id || message.clientMsgId;
          const clientKey = message.clientMsgId ? `c:${message.clientMsgId}` : null;
          if (
            seenKeysRef.current.has(dedupeKey) ||
            (clientKey && seenKeysRef.current.has(clientKey))
          ) {
            return;
          }
          seenKeysRef.current.add(dedupeKey);
          if (clientKey) seenKeysRef.current.add(clientKey);
          if (seenKeysRef.current.size > 600) {
            // 只保留最近一段 key，防止长时间运行无限增长
            seenKeysRef.current = new Set([...seenKeysRef.current].slice(-300));
          }

          queryClient.setQueryData<GuestChatMessagesPage | undefined>(
            guestChatKeys.messages(sessionId),
            (prev) =>
              prev
                ? { ...prev, messages: upsertGuestChatMessage(prev.messages, message) }
                : prev,
          );
          queryClient.setQueryData<GuestChatOverview | undefined>(
            guestChatKeys.overview(storeId),
            (prev) => applyGuestChatMessageToOverview(prev, message),
          );

          const onThisThread = pathnameRef.current.startsWith(`/guest-chat/${sessionId}`);
          if (message.senderType === "GUEST" && !onThisThread) {
            const now = Date.now();
            if (now - lastHapticAtRef.current >= 3_000) {
              lastHapticAtRef.current = now;
              newMessageTap();
            }
          }
          return;
        }

        if (event === GUEST_CHAT_SOCKET_EVENTS.CLOSED) {
          const data = payload as GuestChatClosedEventPayload | null;
          if (!data || (data.storeId && data.storeId !== storeId)) return;
          const sessionId = typeof data.sessionId === "string" ? data.sessionId : "";
          if (!sessionId) return;
          queryClient.setQueryData<GuestChatOverview | undefined>(
            guestChatKeys.overview(storeId),
            (prev) => removeGuestChatThreadFromOverview(prev, sessionId),
          );
          queryClient.setQueryData<GuestChatMessagesPage | undefined>(
            guestChatKeys.messages(sessionId),
            (prev) => markGuestChatMessagesClosed(prev),
          );
        }
      },
    });

    return () => {
      disconnect();
    };
  }, [enabled, storeId, queryClient]);

  return null;
}