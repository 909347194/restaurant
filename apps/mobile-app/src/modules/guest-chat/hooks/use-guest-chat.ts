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
import { GUEST_CHAT_PAGE_SIZE, type GuestChatOverview } from "../types";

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
 * 本店活跃顾客线程 overview。
 *
 * 刷新策略与群聊未读一致：停留时 Socket 实时更新为主，30 秒轮询 + 回前台刷新兜底；
 * 列表、门店页顶部「顾客」Tab 角标、底部「门店」Tab 角标共用这一份查询缓存。
 */
export function useGuestChatOverview() {
  const { enabled, storeId } = useGuestChatScope();
  return useQuery({
    queryKey: guestChatKeys.overview(storeId ?? "none"),
    queryFn: async () => normalizeGuestChatOverview(await guestChatApi.overview()),
    enabled,
    staleTime: 10_000,
    refetchInterval: 30_000,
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

/** 顾客消息总未读（顶部/底部角标共用；禁用或无数据时返回 0） */
export function useGuestChatUnread(): number {
  const { enabled } = useGuestChatScope();
  const query = useGuestChatOverview();
  if (!enabled) return 0;
  return query.data?.totalUnread ?? 0;
}

/** 单桌最新一页消息（历史翻页由对话页维护 older 状态） */
export function useGuestChatMessages(sessionId: string | undefined) {
  const { enabled } = useGuestChatScope();
  return useQuery({
    queryKey: guestChatKeys.messages(sessionId ?? "none"),
    queryFn: async () =>
      normalizeGuestChatMessagesPage(
        await guestChatApi.messages({ sessionId: sessionId as string, limit: GUEST_CHAT_PAGE_SIZE }),
      ),
    enabled: enabled && Boolean(sessionId),
    // 服务端聊天仅内存保存、每日 02:00 清空：每次进入单桌都以服务端最新页为准，不信任跨清空旧缓存
    staleTime: 0,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

/** 进入单桌对话页标记该桌已读：成功后立即清零该线程未读并重算总未读 */
export function useMarkGuestChatRead() {
  const { storeId } = useGuestChatScope();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) => guestChatApi.markRead(sessionId),
    onSuccess: (result, sessionId) => {
      queryClient.setQueryData<GuestChatOverview | undefined>(
        guestChatKeys.overview(storeId ?? "none"),
        (prev) => {
          if (result?.overview) return normalizeGuestChatOverview(result.overview);
          return applyGuestChatReadToOverview(prev, sessionId);
        },
      );
    },
  });
}