import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { StoreChatGroups } from "@restaurant/shared";

import { useSessionStore } from "@/src/core/auth/session.store";
import { isHeadquarters } from "@/src/core/permissions/access";
import { chatApi, chatKeys } from "./api";

/**
 * 群聊未读（M7；总部视角为全店合计）。
 *
 * 刷新策略（和群聊页里的 socket 实时互补）：
 * - 停在群聊页：socket 收到新消息即通过 useMarkChatRead 标已读，角标不会涨；
 * - 离开群聊页（切「我」/「数据」Tab、锁屏、切去别的 App）：socket 不在，靠轮询兜底，
 *   30 秒一次足够——对讲机群的未读不是秒级 SLA，但「回到前台立刻刷新」必须做（focusManager 由 AppState 驱动）。
 *
 * 口径分流：
 * - 门店员工：GET /chat/unread → 本店未读数；
 * - 总部职能域：GET /chat/groups → totalUnread（全部门店群未读合计；与首页群聊列表共用同一份缓存）。
 */
const UNREAD_POLL_MS = 30_000;

/** 总部首页群聊列表数据（门店账号不会启用该查询） */
export function useChatGroups() {
  const user = useSessionStore((state) => state.user);
  const status = useSessionStore((state) => state.status);
  const hq = isHeadquarters(user);

  return useQuery({
    queryKey: chatKeys.groups(),
    queryFn: () => chatApi.groups(),
    enabled: status === "authenticated" && Boolean(user?.id) && hq,
    staleTime: 10_000,
    refetchOnWindowFocus: true,
  });
}

export function useChatUnread(): number {
  const user = useSessionStore((state) => state.user);
  const status = useSessionStore((state) => state.status);
  const hq = isHeadquarters(user);
  const authed = status === "authenticated" && Boolean(user?.id);

  const singleQuery = useQuery({
    queryKey: chatKeys.unread(),
    queryFn: () => chatApi.unread(),
    enabled: authed && !hq,
    staleTime: 10_000,
    refetchInterval: UNREAD_POLL_MS,
    // 全局关掉了 refetchOnWindowFocus（避免 Tab 切换全量重拉），这里单独打开：
    // 回到前台时未读必须是最新的（后台期间收不到 socket 的新消息）
    refetchOnWindowFocus: true,
    // 角标接口失败不打扰用户：静默按 0 处理，进群聊页时自身会报错
    retry: false,
  });

  const groupsQuery = useQuery({
    queryKey: chatKeys.groups(),
    queryFn: () => chatApi.groups(),
    enabled: authed && hq,
    staleTime: 10_000,
    refetchInterval: UNREAD_POLL_MS,
    refetchOnWindowFocus: true,
    retry: false,
  });

  return hq ? (groupsQuery.data?.totalUnread ?? 0) : (singleQuery.data?.unreadCount ?? 0);
}

/** 标记某门店群已读到此刻：本地立即清掉该店未读（单店角标 + 总部列表项/合计），不等下一次轮询 */
export function useMarkChatRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (storeId: string) => chatApi.markRead(storeId),
    onSuccess: (data, storeId) => {
      queryClient.setQueryData(chatKeys.unread(), data);
      queryClient.setQueryData<StoreChatGroups>(chatKeys.groups(), (prev) => {
        if (!prev) return prev;
        let cleared = 0;
        const items = prev.items.map((item) => {
          if (item.storeId !== storeId || item.unreadCount === 0) return item;
          cleared += item.unreadCount;
          return { ...item, unreadCount: 0 };
        });
        if (cleared === 0) return prev;
        return { ...prev, items, totalUnread: Math.max(0, prev.totalUnread - cleared) };
      });
    },
  });
}
