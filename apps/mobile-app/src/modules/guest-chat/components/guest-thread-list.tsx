import { useCallback, useState } from "react";
import { FlatList, Pressable, View } from "react-native";
import { router } from "expo-router";
import { ChevronRight, MessageCircle } from "lucide-react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { readableMessage } from "@/src/core/http/errors";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { cn } from "@/lib/utils";
import { formatChatTime } from "@/src/modules/chat/lib/format";
import {
  useGuestChatOverview,
  useStaffRealtimeStatus,
} from "../hooks/use-guest-chat";
import {
  guestChatTableLabel,
  guestChatTableViewTitle,
  guestChatThreadPreview,
  guestChatThreadSenderPrefix,
  guestChatThreadUnreadBadge,
} from "../lib/format";
import type { GuestChatThreadSummary } from "../types";

const CONNECTION_META: Record<string, { label: string; dot: string }> = {
  connecting: { label: "连接中", dot: "#F59E0B" },
  connected: { label: "实时", dot: "#12B76A" },
  reconnecting: { label: "重连中", dot: "#F59E0B" },
  disconnected: { label: "已离线", dot: "#B5BCC7" },
};

/**
 * 门店页「顾客」列：本店活跃桌台线程列表。
 *
 * 不嵌 SafeArea（由 StoreHubScreen 统一处理安全区与页头）；不在这里标已读，
 * 只有进入单桌对话页才 POST /chat/guest/read。
 */
export function GuestThreadList({ embedded = true }: { embedded?: boolean }) {
  const query = useGuestChatOverview();
  const connection = useStaffRealtimeStatus();
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await query.refetch();
    } finally {
      setRefreshing(false);
    }
  }, [query]);

  const threads = query.data?.threads ?? [];
  const totalUnread = query.data?.totalUnread ?? 0;
  const waitingCount = query.data?.waitingCount ?? 0;
  const errorText = query.error ? readableMessage(query.error) : null;
  const connectionMeta = CONNECTION_META[connection] ?? CONNECTION_META.disconnected!;

  const openThread = (thread: GuestChatThreadSummary) => {
    router.push({
      pathname: "/guest-chat/[sessionId]",
      params: {
        sessionId: thread.sessionId,
        tableName: thread.tableName,
        partySize: thread.partySize > 0 ? String(thread.partySize) : "",
      },
    });
  };

  const renderItem = ({ item }: { item: GuestChatThreadSummary }) => {
    const last = item.lastMessage;
    const preview = guestChatThreadPreview(last);
    const prefix = last ? guestChatThreadSenderPrefix(last.senderType) : "";
    const unreadBadge = guestChatThreadUnreadBadge(item.unreadCount);
    const tableCode = item.tableName.replace(/桌$/, "");
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`打开${guestChatTableLabel(item.tableName)}顾客对话${
          item.unreadCount > 0 ? `，${item.unreadCount} 条未读` : ""
        }`}
        onPress={() => openThread(item)}
        className={cn(
          "border-border/70 bg-card mb-2.5 flex-row items-center gap-3 rounded-2xl border px-3.5 py-3 active:opacity-85",
          item.waitingForReply && "border-warning/40",
        )}
      >
        <View className="bg-accent h-12 w-12 items-center justify-center rounded-2xl">
          <Text
            className="text-primary text-[14px] font-bold leading-[18px]"
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {tableCode || "桌"}
          </Text>
        </View>

        <View className="flex-1">
          <View className="flex-row items-center gap-2">
            <Text
              className="text-foreground flex-1 text-[15px] font-semibold"
              numberOfLines={1}
            >
              {guestChatTableViewTitle(item.tableName, item.partySize)}
            </Text>
            {item.waitingForReply ? (
              <View className="border-warning/25 bg-warning/10 rounded-full border px-1.5 py-[1px]">
                <Text className="text-warning text-[10px] font-semibold">待回复</Text>
              </View>
            ) : null}
            <Text className="text-muted-foreground text-[11px]" numberOfLines={1}>
              {item.lastAt ? formatChatTime(item.lastAt) : ""}
            </Text>
          </View>

          <View className="mt-1.5 flex-row items-center gap-2">
            <Text
              className={cn(
                "flex-1 text-[12.5px] leading-4",
                item.unreadCount > 0 ? "text-foreground" : "text-muted-foreground",
              )}
              numberOfLines={1}
            >
              {prefix}
              {preview}
            </Text>
            {unreadBadge ? (
              <View
                accessibilityLabel={`${item.unreadCount} 条未读`}
                className="bg-destructive h-[18px] min-w-[18px] items-center justify-center rounded-full px-1"
              >
                <Text className="text-[10px] font-bold leading-4 text-white">{unreadBadge}</Text>
              </View>
            ) : null}
          </View>
        </View>

        <Icon as={ChevronRight} size={16} className="text-muted-foreground/70" />
      </Pressable>
    );
  };

  return (
    <View className="flex-1 bg-background">
      <View className="px-4 pb-1 pt-3">
        <View className="border-border/70 bg-card flex-row items-center gap-3 rounded-2xl border px-3.5 py-3">
          <View
            className={cn(
              "h-10 w-10 items-center justify-center rounded-2xl",
              waitingCount > 0 ? "bg-warning/10" : "bg-accent",
            )}
          >
            <Icon
              as={MessageCircle}
              size={19}
              className={waitingCount > 0 ? "text-warning" : "text-primary"}
            />
          </View>
          <View className="flex-1">
            <Text className="text-foreground text-[15px] font-semibold">
              {waitingCount > 0 ? `${waitingCount} 桌待回复` : "暂无待回复"}
            </Text>
            <Text className="text-muted-foreground mt-0.5 text-[11px]">
              {threads.length} 桌活跃 · {totalUnread > 0 ? `${totalUnread} 条未读` : "全部已读"}
            </Text>
            <Text className="text-muted-foreground/80 mt-0.5 text-[10px]">
              聊天记录仅当日保留，每日 02:00 自动清空
            </Text>
          </View>
          <View className="bg-muted flex-row items-center gap-1.5 rounded-full px-2.5 py-1">
            <View
              style={{ backgroundColor: connectionMeta.dot }}
              className="h-1.5 w-1.5 rounded-full"
            />
            <Text className="text-muted-foreground text-[11px] font-medium">
              {connectionMeta.label}
            </Text>
          </View>
        </View>
        {errorText && threads.length > 0 ? (
          <InlineError message={errorText} className="mb-1 mt-2" />
        ) : null}
      </View>

      <FlatList
        data={threads}
        keyExtractor={(item) => item.sessionId}
        renderItem={renderItem}
        className="flex-1"
        contentContainerStyle={{
          flexGrow: 1,
          paddingHorizontal: 16,
          paddingTop: 6,
          paddingBottom: embedded ? 112 : 24,
        }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={appRefreshControl(refreshing, () => void onRefresh())}
        ListEmptyComponent={
          query.isLoading ? (
            <LoadingState label="正在读取顾客消息…" className="flex-1" />
          ) : query.isError ? (
            <View className="flex-1 items-center justify-center px-4">
              <InlineError message={readableMessage(query.error)} className="w-full" />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="重新加载顾客消息"
                onPress={() => void query.refetch()}
                className="bg-primary mt-4 rounded-full px-5 py-2.5 active:opacity-85"
              >
                <Text className="text-primary-foreground text-[14px] font-semibold">
                  重新加载
                </Text>
              </Pressable>
            </View>
          ) : (
            <View className="flex-1 items-center justify-center px-6 py-16">
              <View className="bg-accent h-16 w-16 items-center justify-center rounded-3xl">
                <Icon as={MessageCircle} size={28} className="text-primary" />
              </View>
              <Text className="text-foreground mt-4 text-[17px] font-bold">暂无顾客消息</Text>
              <Text className="text-muted-foreground mt-1.5 text-center text-[13px] leading-5">
                顾客扫码发消息后会出现在这里；点开某桌即可回复，仅本桌顾客可见。
              </Text>
              <View className="bg-muted/80 mt-5 rounded-full px-3 py-1">
                <Text className="text-muted-foreground text-[11px]">
                  仅展示当前活跃桌台 · 聊天记录每日 02:00 清空
                </Text>
              </View>
            </View>
          )
        }
      />
    </View>
  );
}