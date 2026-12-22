import { useCallback } from "react";
import { FlatList, Pressable, RefreshControl, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { MessagesSquare } from "lucide-react-native";
import type { StoreChatGroupSummary } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { Screen } from "@/src/core/ui/screen";
import { readableError } from "@/src/modules/pos/lib/format";
import { cn } from "@/lib/utils";
import { NotificationBell } from "@/src/modules/notification/components/notification-bell";
import { NameAvatar } from "../components/name-avatar";
import { useChatGroups } from "../hooks";
import { formatChatTime, unreadBadgeText } from "../lib/format";

/**
 * 总部首页 · 群聊列表（总部职能域的默认首页）。
 *
 * 门店员工进 App 直接落在本店群聊（「一个门店一个群」）；总部账号不属于任何单店，
 * 首页给的是「全部门店群列表」：每个可见门店一行（门店名 + 最新一条消息摘要 + 时间 + 未读数），
 * 按最近消息倒序，点进 `/chat/[storeId]` 复用同一套群聊页（总部可发言）。
 *
 * 数据：GET /chat/groups（服务端按数据范围给门店、算未读与最新消息，端上不自己拼）。
 * 实时性：与首页角标共用同一份查询缓存（useChatUnread 每 30 秒轮询 + 回前台刷新），
 * 另外每次回到本页 refetch 一次；总部 Socket 未加入各门店 Room，故不依赖推送。
 */
export function ChatGroupsScreen() {
  const query = useChatGroups();
  const data = query.data;
  const items = data?.items ?? [];
  const totalUnread = data?.totalUnread ?? 0;

  // 从某个门店群返回列表时，最新消息/未读必须立刻反映刚看到的状态
  useFocusEffect(
    useCallback(() => {
      void query.refetch();
      // query.refetch 在 TanStack Query 中引用稳定，只在获得焦点时触发
    }, [query.refetch]),
  );

  const onRefresh = useCallback(async () => {
    await query.refetch();
  }, [query.refetch]);

  const renderItem = ({ item }: { item: StoreChatGroupSummary }) => {
    const badge = unreadBadgeText(item.unreadCount);
    const last = item.lastMessage;
    const preview = last ? `${last.senderName}：${last.content}` : "暂无消息，发第一条打个招呼";
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${item.storeName}门店群${badge ? `，${badge} 条未读` : ""}`}
        onPress={() =>
          router.push({ pathname: "/chat/[storeId]", params: { storeId: item.storeId } })
        }
        className="active:bg-accent flex-row items-center gap-3 rounded-2xl px-2 py-3"
      >
        <NameAvatar name={item.storeName} size={46} />
        <View className="flex-1">
          <View className="flex-row items-center gap-2">
            <Text className="text-foreground flex-1 text-[15.5px] font-semibold" numberOfLines={1}>
              {item.storeName}
            </Text>
            {last ? (
              <Text className="text-muted-foreground text-[11px]">
                {formatChatTime(last.createdAt)}
              </Text>
            ) : null}
          </View>
          <View className="mt-0.5 flex-row items-center gap-2">
            <Text
              className={cn(
                "flex-1 text-[12.5px] leading-5",
                badge ? "text-foreground font-medium" : "text-muted-foreground",
              )}
              numberOfLines={1}
            >
              {preview}
            </Text>
            {badge ? (
              <View className="bg-destructive min-w-[18px] items-center justify-center rounded-full px-1.5 py-[2px]">
                <Text className="text-[10px] font-bold text-white">{badge}</Text>
              </View>
            ) : null}
          </View>
        </View>
      </Pressable>
    );
  };

  return (
    <Screen edges={["top", "left", "right"]} className="bg-background">
      <View className="flex-row items-start justify-between px-5 pb-2 pt-3">
        <View className="flex-1">
          <Text className="text-foreground text-[28px] font-bold">群聊</Text>
          <Text className="text-muted-foreground mt-1 text-[13px]">
            {data
              ? `${items.length} 个门店群${totalUnread > 0 ? ` · ${totalUnread} 条未读` : " · 全部已读"}`
              : "全部门店群 · 按数据范围展示"}
          </Text>
        </View>
        <NotificationBell size={36} iconSize={18} className="mt-0.5" />
      </View>

      {query.isLoading && !data ? (
        <LoadingState label="正在加载门店群…" className="flex-1" />
      ) : query.isError && !data ? (
        <View className="flex-1 items-center justify-center px-6 pb-24">
          <InlineError message={readableError(query.error, "门店群加载失败")} className="w-full" />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重新加载门店群"
            onPress={() => void query.refetch()}
            className="bg-primary mt-4 rounded-full px-5 py-2.5 active:opacity-85"
          >
            <Text className="text-primary-foreground text-[14px] font-semibold">重新加载</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => item.storeId}
          renderItem={renderItem}
          className="flex-1"
          contentContainerStyle={{
            flexGrow: 1,
            paddingHorizontal: 12,
            paddingTop: 4,
            paddingBottom: 112,
            width: "100%",
            maxWidth: 720,
            alignSelf: "center",
          }}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={query.isRefetching}
              onRefresh={() => void onRefresh()}
              tintColor="#089151"
            />
          }
          ItemSeparatorComponent={() => <View className="bg-border/60 ml-[58px] h-px" />}
          ListEmptyComponent={
            <View className="flex-1 items-center justify-center px-8 py-16">
              <View className="bg-accent h-16 w-16 items-center justify-center rounded-3xl">
                <Icon as={MessagesSquare} size={28} className="text-primary" />
              </View>
              <Text className="text-foreground mt-4 text-[17px] font-bold">暂无可见门店群</Text>
              <Text className="text-muted-foreground mt-1.5 text-center text-[13px] leading-5">
                门店群按门店自动建群；当前账号的数据范围内还没有门店，或尚未开通数据范围。
              </Text>
            </View>
          }
        />
      )}
    </Screen>
  );
}
