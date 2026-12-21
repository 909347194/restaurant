import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useSessionStore } from "@/src/core/auth/session.store";
import { chatApi, chatKeys } from "./api";

/**
 * 门店群未读（M7）。
 *
 * 刷新策略（和群聊页里的 socket 实时互补）：
 * - 停在群聊页：socket 收到新消息即通过 useMarkChatRead 标已读，角标不会涨；
 * - 离开群聊页（切「我」/「考勤」Tab、锁屏、切去别的 App）：socket 不在，靠轮询兜底，
 *   30 秒一次足够——对讲机群的未读不是秒级 SLA，但「回到前台立刻刷新」必须做（focusManager 由 AppState 驱动）。
 *
 * 无门店群的账号（总部/财务）：接口返回 0，不显示角标，也不报错。
 */
const UNREAD_POLL_MS = 30_000;

export function useChatUnread(): number {
  const user = useSessionStore((state) => state.user);
  const status = useSessionStore((state) => state.status);

  const query = useQuery({
    queryKey: chatKeys.unread(),
    queryFn: () => chatApi.unread(),
    enabled: status === "authenticated" && Boolean(user?.id),
    staleTime: 10_000,
    refetchInterval: UNREAD_POLL_MS,
    // 全局关掉了 refetchOnWindowFocus（避免 Tab 切换全量重拉），这里单独打开：
    // 回到前台时未读必须是最新的（后台期间收不到 socket 的新消息）
    refetchOnWindowFocus: true,
    // 角标接口失败不打扰用户：静默按 0 处理，进群聊页时自身会报错
    retry: false,
  });

  return query.data?.unreadCount ?? 0;
}

/** 标记本店群已读到此刻：成功后直接把未读缓存置 0，不等下一次轮询 */
export function useMarkChatRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (storeId: string) => chatApi.markRead(storeId),
    onSuccess: (data) => {
      queryClient.setQueryData(chatKeys.unread(), data);
    },
  });
}
