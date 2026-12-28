import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useSessionStore } from "@/src/core/auth/session.store";
import { isHeadquarters } from "@/src/core/permissions/access";
import {
  connectStaffSocket,
  type RealtimeStatus,
} from "@/src/core/realtime/socket";
import { guestChatApi, guestChatKeys } from "../api";
import {
  applyGuestChatReadToOverview,
  normalizeGuestChatMessagesPage,
  normalizeGuestChatOverview,
} from "../lib/format";
import { GUEST_CHAT_PAGE_SIZE, type GuestChatChannel, type GuestChatOverview } from "../types";

/** 轮询间隔：60s ±10s 随机抖动（50–70s），避免多端同时打点 */
export function guestChatPollInterval(): number {
  return 50_000 + Math.floor(Math.random() * 20_001);
}

/**
 * 顾客接待能力范围：
 * - 必须已登录；
 * - 必须是门店账号（总部职能域不请求、不展示顾客聊天）；
 * - 员工端 P0 仅本店在职员工可用（后端硬校验，App 端只做入口收敛）。
 */
export function useGuestChatScope() {
  const user = useSessionStore((state) => state.user);
  const status = useSessionStore((state) => state.status);
  const hq = isHeadquarters(user);
  const storeId = user?.storeId ?? null;
  const enabled = status === "authenticated" && Boolean(user?.id) && Boolean(storeId) && !hq;
  return { user, status, hq, storeId, enabled };
}

/**
 * 本店顾客线程 overview（接待中 + 已结束）。
 *
 * Socket 实时为主；轮询 60s ±10s 抖动兜底；断线重连 / App 回前台由 RealtimeBridge 立即失效重拉。
 * 04:00 sweep 后收到 store:guest-chat:reset 会清理缓存并重拉。
 */
export function useGuestChatOverview() {
  const { enabled, storeId } = useGuestChatScope();
  return useQuery({
    queryKey: guestChatKeys.overview(storeId ?? "none"),
    queryFn: async () => normalizeGuestChatOverview(await guestChatApi.overview()),
    enabled,
    staleTime: 20_000,
    refetchInterval: guestChatPollInterval,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

/** 员工实时通道状态（列表/对话页右上角小圆点） */
export function useStaffRealtimeStatus(): RealtimeStatus | "connecting" {
  const [status, setStatus] = useState<RealtimeStatus | "connecting">("connecting");
  useEffect(() => {
    return connectStaffSocket({
      onStatus: (next) => setStatus(next),
    });
  }, []);
  return status;
}

/** 顾客消息总未读（顶部/底部角标共用；只统计接待中；禁用或无数据时返回 0） */
export function useGuestChatUnread(): number {
  const { enabled } = useGuestChatScope();
  const query = useGuestChatOverview();
  if (!enabled) return 0;
  return (query.data?.totalUnread ?? 0) + (query.data?.inquiryUnread ?? 0);
}

/** 单桌最新一页消息（历史翻页由对话页维护 older 状态） */
export function useGuestChatMessages(
  sessionId: string | undefined,
  channel: GuestChatChannel = "TABLE",
) {
  const { enabled } = useGuestChatScope();
  return useQuery({
    queryKey: guestChatKeys.messages(sessionId ?? "none"),
    queryFn: async () =>
      normalizeGuestChatMessagesPage(
        channel === "INQUIRY"
          ? await guestChatApi.inquiryMessages({
              threadId: sessionId as string,
              limit: GUEST_CHAT_PAGE_SIZE,
            })
          : await guestChatApi.messages({ sessionId: sessionId as string, limit: GUEST_CHAT_PAGE_SIZE }),
      ),
    enabled: enabled && Boolean(sessionId),
    // 服务端每日 04:00 sweep 清理；缓存失效由 resetEpoch/dayKey 与 reset 事件驱动
    staleTime: 5_000,
    refetchInterval: guestChatPollInterval,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

/** 进入单桌对话页标记该桌已读：成功后立即清零该线程未读并重算总未读 */
export function useMarkGuestChatRead(channel: GuestChatChannel = "TABLE") {
  const { storeId } = useGuestChatScope();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) =>
      channel === "INQUIRY"
        ? guestChatApi.inquiryMarkRead(sessionId)
        : guestChatApi.markRead(sessionId),
    onSuccess: (result, sessionId) => {
      queryClient.setQueryData<GuestChatOverview | undefined>(
        guestChatKeys.overview(storeId ?? "none"),
        (prev) => {
          if (result?.overview) return normalizeGuestChatOverview(result.overview);
          return applyGuestChatReadToOverview(prev, sessionId, channel);
        },
      );
    },
  });
}