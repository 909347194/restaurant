import { useState } from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { BellOff, Megaphone } from "lucide-react-native";
import type { Announcement } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { ScreenScroll } from "@/src/core/ui/screen";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { readableError } from "@/src/modules/pos/lib/format";
import { cn } from "@/lib/utils";
import { announcementApi, announcementKeys } from "../api";
import { AnnouncementDetailSheet } from "../components/announcement-detail-sheet";
import { ANNOUNCEMENT_TAG, formatWindow } from "../lib/view";

/**
 * 公告列表（工作台入口）：展示本人可见的全部公告（展示中 / 未开始 / 已过期），
 * 点任意一条打开详情并记为已读。发布与撤回只在 Web 管理后台，App 不提供任何写入口。
 */
export function AnnouncementScreen() {
  const user = useSessionStore((state) => state.user);
  const [opened, setOpened] = useState<Announcement[]>([]);

  const query = useQuery({
    queryKey: announcementKeys.list(user?.id ?? null),
    queryFn: () => announcementApi.list(),
    enabled: Boolean(user),
    staleTime: 30_000,
  });

  const items = query.data?.items ?? [];
  const activeCount = items.filter((item) => item.status === "ACTIVE").length;
  const unreadCount = items.filter((item) => !item.read && item.status === "ACTIVE").length;

  return (
    <ScreenScroll
      className="bg-background"
      refreshControl={
        <RefreshControl
          refreshing={query.isRefetching}
          onRefresh={() => void query.refetch()}
          tintColor="#089151"
        />
      }
    >
      <ScreenHeader
        title="公告"
        description={
          items.length > 0
            ? `${activeCount} 条展示中${unreadCount > 0 ? ` · ${unreadCount} 条未读` : ""}`
            : "管理后台发布 · 到期自动消失"
        }
      />

      {query.isPending ? (
        <LoadingState label="正在读取公告…" />
      ) : query.isError ? (
        <View className="px-4">
          <InlineError message={readableError(query.error, "公告加载失败")} />
          <Pressable
            accessibilityRole="button"
            onPress={() => void query.refetch()}
            className="bg-primary mt-4 items-center rounded-full py-2.5 active:opacity-85"
          >
            <Text className="text-primary-foreground text-[14px] font-semibold">重新加载</Text>
          </Pressable>
        </View>
      ) : items.length === 0 ? (
        <View className="items-center px-6 py-14">
          <View className="bg-muted h-14 w-14 items-center justify-center rounded-2xl">
            <Icon as={BellOff} size={24} className="text-muted-foreground" />
          </View>
          <Text className="text-foreground mt-3 text-[14px] font-semibold">暂时没有公告</Text>
          <Text className="text-muted-foreground mt-1 text-center text-[12px] leading-5">
            管理后台发布后，生效期间会显示在门店群聊顶部
          </Text>
        </View>
      ) : (
        <View className="gap-3 px-4 pb-8">
          {items.map((item) => {
            const tag = ANNOUNCEMENT_TAG[item.status] ?? ANNOUNCEMENT_TAG.EXPIRED!;
            const dim = item.status !== "ACTIVE";
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityLabel={`公告 ${item.title}`}
                onPress={() => setOpened([item])}
                className={cn(
                  "border-border/70 bg-card active:opacity-85 rounded-2xl border p-4",
                  dim && "opacity-70",
                )}
              >
                <View className="flex-row items-center gap-2">
                  {!item.read && item.status === "ACTIVE" ? (
                    <View className="bg-destructive h-2 w-2 rounded-full" />
                  ) : (
                    <Icon as={Megaphone} size={14} className="text-primary" />
                  )}
                  <Text
                    className="text-foreground flex-1 text-[15px] font-bold leading-6"
                    numberOfLines={1}
                  >
                    {item.title}
                  </Text>
                  <View className={cn("rounded-full px-2 py-0.5", tag.className)}>
                    <Text className="text-[10px] font-semibold">{tag.label}</Text>
                  </View>
                </View>
                <Text
                  className="text-muted-foreground mt-1.5 text-[12.5px] leading-5"
                  numberOfLines={2}
                >
                  {item.body}
                </Text>
                <Text className="text-muted-foreground mt-2 text-[11px]">
                  {formatWindow(item.startAt, item.endAt)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      <AnnouncementDetailSheet items={opened} onClose={() => setOpened([])} />
    </ScreenScroll>
  );
}
