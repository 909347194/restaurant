import { useState } from "react";
import { Pressable, View } from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import {
  BellOff,
  CalendarDays,
  CheckCheck,
  ClipboardCheck,
  ClipboardList,
  Megaphone,
  MessageSquare,
  type LucideIcon,
} from "lucide-react-native";
import type { NotificationItem, NotificationList } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { ScreenScroll } from "@/src/core/ui/screen";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { useRefreshOnFocus } from "@/src/core/query/use-refresh-on-focus";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { readableError } from "@/src/modules/pos/lib/format";
import { cn } from "@/lib/utils";
import { notificationApi, notificationKeys, useNotificationList } from "../api";
import {
  NOTIFICATION_ICON_KEY,
  applyMarkAllRead,
  applyMarkRead,
  formatNotificationTime,
  groupNotificationsByDay,
  resolveNotificationRoute,
  type NotificationIconKey,
} from "../lib/notification-view";

const ICON_BY_KEY: Record<NotificationIconKey, LucideIcon> = {
  schedule: CalendarDays,
  attendance: ClipboardList,
  review: ClipboardCheck,
  announcement: Megaphone,
  chat: MessageSquare,
};

/**
 * 通知中心（铃铛入口进入；二级页）。
 *
 * 设计取舍：
 * - 只承载「与我相关的业务变动」：排班、补卡、复核、公告；不做消息流，不堆操作按钮；
 * - 按「今天 / 昨天 / 更早」分段落（参考系统通知中心），最久只展示最近 50 条，不做无限翻页；
 * - 未读 = 左侧品牌色图标块 + 右上红点；已读回退成灰底图标，不用删除线或整行变灰；
 * - 点一条：立即乐观标已读 → 按 data.route 白名单跳到对应页面（不认识的只标已读不跳）；
 * - 右上「全部已读」只在有未读时出现；无未读时整个头部干净。
 */
export function NotificationScreen() {
  const userId = useSessionStore((state) => state.user?.id ?? null);
  const queryClient = useQueryClient();
  const query = useNotificationList();
  const [actionError, setActionError] = useState<string | null>(null);

  const listKey = notificationKeys.list(userId);
  const unreadKey = notificationKeys.unread(userId);

  const markRead = useMutation({
    mutationFn: (id: string) => notificationApi.markRead(id),
    onMutate: async (id) => {
      setActionError(null);
      await queryClient.cancelQueries({ queryKey: notificationKeys.all });
      const previous = queryClient.getQueryData<NotificationList>(listKey);
      if (previous) {
        const next = applyMarkRead(previous, id, new Date().toISOString());
        queryClient.setQueryData(listKey, next);
        queryClient.setQueryData(unreadKey, { count: next.unreadCount });
      }
      return { previous };
    },
    onError: (error, _id, context) => {
      if (context?.previous) {
        queryClient.setQueryData(listKey, context.previous);
        queryClient.setQueryData(unreadKey, { count: context.previous.unreadCount });
      }
      setActionError(readableError(error, "标记已读失败，请稍后重试"));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: notificationKeys.all });
    },
  });

  const markAll = useMutation({
    mutationFn: () => notificationApi.markAllRead(),
    onMutate: async () => {
      setActionError(null);
      await queryClient.cancelQueries({ queryKey: notificationKeys.all });
      const previous = queryClient.getQueryData<NotificationList>(listKey);
      if (previous) {
        const next = applyMarkAllRead(previous, new Date().toISOString());
        queryClient.setQueryData(listKey, next);
        queryClient.setQueryData(unreadKey, { count: 0 });
      }
      return { previous };
    },
    onError: (error, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(listKey, context.previous);
        queryClient.setQueryData(unreadKey, { count: context.previous.unreadCount });
      }
      setActionError(readableError(error, "全部标已读失败，请稍后重试"));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: notificationKeys.all });
    },
  });

  useRefreshOnFocus(query.refetch);

  const items = query.data?.items ?? [];
  const unreadCount = query.data?.unreadCount ?? 0;
  const nowMs = Date.now();
  const sections = groupNotificationsByDay(items, nowMs);

  const onOpen = (item: NotificationItem) => {
    // 不等上一条完成：乐观更新已把该条标为已读，连点不同条目都会各自发请求并各自回滚
    if (item.readAt === null) markRead.mutate(item.id);
    const route = resolveNotificationRoute(item.data);
    if (route) router.push(route as never);
  };

  const markAllButton =
    unreadCount > 0 ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="全部标为已读"
        disabled={markAll.isPending}
        onPress={() => markAll.mutate()}
        className="border-border bg-card active:bg-accent h-10 flex-row items-center gap-1.5 rounded-full border px-3.5"
      >
        <Icon as={CheckCheck} size={14} className="text-primary" />
        <Text className="text-foreground text-[12.5px] font-semibold">全部已读</Text>
      </Pressable>
    ) : undefined;

  return (
    <ScreenScroll
      className="bg-background"
      bottomInset={32}
      refreshControl={appRefreshControl(query.isRefetching, () => void query.refetch())}
    >
      <ScreenHeader
        title="通知"
        showBack
        right={markAllButton}
        description={
          items.length > 0
            ? unreadCount > 0
              ? `${unreadCount} 条未读`
              : "全部已读"
            : undefined
        }
      />

      {actionError ? <InlineError message={actionError} className="mb-3" /> : null}

      {query.isPending ? (
        <LoadingState label="正在读取通知…" />
      ) : query.isError ? (
        <View className="gap-3 px-1 pt-2">
          <InlineError message={readableError(query.error, "通知加载失败")} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重新加载通知"
            onPress={() => void query.refetch()}
            className="bg-primary items-center rounded-full py-2.5 active:opacity-85"
          >
            <Text className="text-primary-foreground text-[14px] font-semibold">重新加载</Text>
          </Pressable>
        </View>
      ) : items.length === 0 ? (
        <View className="items-center px-6 py-16">
          <View className="bg-muted h-14 w-14 items-center justify-center rounded-2xl">
            <Icon as={BellOff} size={24} className="text-muted-foreground" />
          </View>
          <Text className="text-foreground mt-3 text-[14px] font-semibold">暂无通知</Text>
          <Text className="text-muted-foreground mt-1 text-center text-[12px] leading-5">
            排班变动、考勤补卡与复核、新公告会在这里提醒
          </Text>
        </View>
      ) : (
        <View className="gap-5 pb-6">
          {sections.map((section) => (
            <View key={section.label}>
              <Text className="text-muted-foreground mb-2 ml-1 text-[12px] font-medium">
                {section.label}
              </Text>
              <View className="gap-2">
                {section.items.map((item) => {
                  const unread = item.readAt === null;
                  const IconComponent = ICON_BY_KEY[NOTIFICATION_ICON_KEY[item.type]];
                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      accessibilityLabel={`${item.title}，${unread ? "未读" : "已读"}`}
                      onPress={() => onOpen(item)}
                      className={cn(
                        "flex-row gap-3 rounded-2xl border p-3.5 active:opacity-85",
                        unread ? "border-primary/25 bg-primary/5" : "border-border/70 bg-card",
                      )}
                    >
                      <View
                        className={cn(
                          "h-9 w-9 items-center justify-center rounded-xl",
                          unread ? "bg-primary/15" : "bg-muted",
                        )}
                      >
                        <Icon
                          as={IconComponent}
                          size={17}
                          className={unread ? "text-primary" : "text-muted-foreground"}
                        />
                      </View>
                      <View className="flex-1">
                        <View className="flex-row items-center gap-2">
                          <Text
                            className={cn(
                              "text-foreground flex-1 text-[14.5px] leading-5",
                              unread ? "font-semibold" : "font-medium",
                            )}
                            numberOfLines={1}
                          >
                            {item.title}
                          </Text>
                          <Text className="text-muted-foreground text-[11px]">
                            {formatNotificationTime(item.createdAt, nowMs)}
                          </Text>
                        </View>
                        {item.body ? (
                          <Text
                            className="text-muted-foreground mt-1 text-[12.5px] leading-5"
                            numberOfLines={2}
                          >
                            {item.body}
                          </Text>
                        ) : null}
                      </View>
                      {unread ? (
                        <View className="bg-destructive mt-1.5 h-2 w-2 rounded-full" />
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ))}
        </View>
      )}
    </ScreenScroll>
  );
}
