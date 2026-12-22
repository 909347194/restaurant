import { useQuery } from "@tanstack/react-query";
import type {
  NotificationItem,
  NotificationList,
  RegisterDeviceTokenInput,
} from "@restaurant/shared";

import { http } from "@/src/core/http/client";
import { useSessionStore } from "@/src/core/auth/session.store";

/**
 * 通知域接口（对应后端 apps/api/src/modules/notification）。
 *
 * 边界：全部「归本人」——服务端按登录令牌取 employeeId，前端不传人、也不能看他人通知。
 * 查询键带 userId：换账号登录时缓存天然隔离（queryClient.clear 之外的第二道保险）。
 */
export const notificationKeys = {
  all: ["notifications"] as const,
  list: (userId: string | null) => ["notifications", "list", userId] as const,
  unread: (userId: string | null) => ["notifications", "unread", userId] as const,
};

export const notificationApi = {
  /** 最近 50 条 + 未读数 */
  list: () => http.get<NotificationList>("/notifications"),
  /** 仅未读数（铃铛角标） */
  unreadCount: () => http.get<{ count: number }>("/notifications/unread-count"),
  markRead: (id: string) => http.post<NotificationItem>(`/notifications/${id}/read`),
  markAllRead: () => http.post<{ updated: number }>("/notifications/read-all"),
  registerDevice: (input: RegisterDeviceTokenInput) =>
    http.post<{ ok: true }>("/notifications/device-tokens", input),
  unregisterDevice: (token: string) =>
    http.del<{ ok: true }>("/notifications/device-tokens", { token }),
};

/** 我的通知列表（通知中心页用） */
export function useNotificationList() {
  const status = useSessionStore((state) => state.status);
  const userId = useSessionStore((state) => state.user?.id ?? null);
  return useQuery({
    queryKey: notificationKeys.list(userId),
    queryFn: notificationApi.list,
    enabled: status === "authenticated",
    staleTime: 15_000,
  });
}

/**
 * 铃铛角标的未读数：30 秒轮询 + 回到前台自动刷新（query 客户端已把 AppState 接到 focus）。
 * 只拉一个数字，比拉整张列表轻；通知中心未读数与它共用同一个缓存键。
 */
export function useNotificationUnreadCount() {
  const status = useSessionStore((state) => state.status);
  const userId = useSessionStore((state) => state.user?.id ?? null);
  return useQuery({
    queryKey: notificationKeys.unread(userId),
    queryFn: notificationApi.unreadCount,
    enabled: status === "authenticated",
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
}
