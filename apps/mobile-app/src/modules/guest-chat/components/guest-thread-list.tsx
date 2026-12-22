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
  splitGuestChatThreads,
} from "../lib/format";
import type { GuestChatThreadSummary } from "../types";

const CONNECTION_META: Record<string, { label: string; dot: string }> = {
  connecting: { label: "连接中", dot: "#F59E0B" },
  connected: { label: "实时", dot: "#12B76A" },
  reconnecting: { label: "重连中", dot: "#F59E0B" },
  disconnected: { label: "已离线", dot: "#B5BCC7" },
};

/**
 * 门店页「顾客」列：顶部「接待中 / 已结束」分段筛选的桌台线程列表。
 *
 * - 接待中：OPEN/SETTLED 且有消息，待回复优先 + 最近消息倒序，未读/待回复只统计这一列；
 * - 已结束：当天尚未被 04:00 sweep 清理的只读会话，按关闭时间倒序，灰化展示；
 * - 不嵌 SafeArea（由 StoreHubScreen 统一处理）；不在这里标已读，进入对话页才 POST /chat/guest/read。
 */
export function GuestThreadList({ embedded = true }: { embedded?: boolean }) {
  const query = useGuestChatOverview();
  const connection = useStaffRealtimeStatus();
  const [refreshing, setRefreshing] = useState(false);
  const [segment, setSegment] = useState<"active" | "closed">("active");

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await query.refetch();
    } finally {
      setRefreshing(false);
    }
  }, [query]);

  const { active: activeThreads, closed: closedThreads } = splitGuestChatThreads(query.data);
  const threads = segment === "active" ? activeThreads : closedThreads;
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
    const isClosed = item.state === "CLOSED";
    const unreadBadge = isClosed ? null : guestChatThreadUnreadBadge(item.unreadCount);
    const tableCode = item.tableName.replace(/桌$/, "");
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`打开${guestChatTableLabel(item.tableName)}顾客${
          isClosed ? "已结束对话（只读）" : "对话"
        }${!isClosed && item.unreadCount > 0 ? `，${item.unreadCount} 条未读` : ""}`}
        onPress={() => openThread(item)}
        className={cn(
          "border-border/70 bg-card mb-2.5 flex-row items-center gap-3 rounded-2xl border px-3.5 py-3 active:opacity-85",
          item.waitingForReply && !isClosed && "border-warning/40",
          isClosed && "bg-muted/40 opacity-75",
        )}
      >
        <View
          className={cn(
            "h-12 w-12 items-center justify-center rounded-2xl",
            isClosed ? "bg-muted" : "bg-accent",
          )}
        >
          <Text
            className={cn(
              "text-[14px] font-bold leading-[18px]",
              isClosed ? "text-muted-foreground" : "text-primary",
            )}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {tableCode || "桌"}
          </Text>
        </View>

        <View className="flex-1">
          <View className="flex-row items-center gap-2">
            <Text
              className={cn(
                "flex-1 text-[15px] font-semibold",
                isClosed ? "text-muted-foreground" : "text-foreground",
              )}
              numberOfLines={1}
            >
              {guestChatTableViewTitle(item.tableName, item.partySize)}
            </Text>
            {isClosed ? (
              <Text className="text-muted-foreground text-[11px]" numberOfLines={1}>
                已结束{item.closedAt ? ` · ${formatChatTime(item.closedAt)}` : ""}
              </Text>
            ) : item.waitingForReply ? (
              <View className="border-warning/25 bg-warning/10 rounded-full border px-1.5 py-[1px]">
                <Text className="text-warning text-[10px] font-semibold">待回复</Text>
              </View>
            ) : null}
            {!isClosed ? (
              <Text className="text-muted-foreground text-[11px]" numberOfLines={1}>
                {item.lastAt ? formatChatTime(item.lastAt) : ""}
              </Text>
            ) : null}
          </View>

          <View className="mt-1.5 flex-row items-center gap-2">
            <Text
              className={cn(
                "flex-1 text-[12.5px] leading-4",
                !isClosed && item.unreadCount > 0 ? "text-foreground" : "text-muted-foreground",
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
              {activeThreads.length} 桌接待中 · {totalUnread > 0 ? `${totalUnread} 条未读` : "全部已读"}
            </Text>
            <Text className="text-muted-foreground/80 mt-0.5 text-[10px]">
              已结束会话仅当日保留，每日 04:00 自动清空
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

        <View className="border-border/70 bg-muted/60 mt-2.5 flex-row rounded-xl border p-1">
          {(
            [
              { key: "active", label: "接待中", count: activeThreads.length },
              { key: "closed", label: "已结束", count: closedThreads.length },
            ] as const
          ).map((option) => {
            const selected = segment === option.key;
            return (
              <Pressable
                key={option.key}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={`${option.label}，${option.count} 桌`}
                onPress={() => setSegment(option.key)}
                className={cn(
                  "flex-1 flex-row items-center justify-center gap-1.5 rounded-lg py-1.5 active:opacity-80",
                  selected && "bg-card",
                )}
              >
                <Text
                  className={cn(
                    "text-[13px]",
                    selected
                      ? "text-foreground font-semibold"
                      : "text-muted-foreground font-medium",
                  )}
                >
                  {option.label}
                </Text>
                <Text
                  className={cn(
                    "text-[11px]",
                    selected ? "text-primary" : "text-muted-foreground/80",
                  )}
                >
                  {option.count}
                </Text>
              </Pressable>
            );
          })}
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
              <Text className="text-foreground mt-4 text-[17px] font-bold">
                {segment === "closed" ? "暂无已结束会话" : "暂无顾客消息"}
              </Text>
              <Text className="text-muted-foreground mt-1.5 text-center text-[13px] leading-5">
                {segment === "closed"
                  ? "本桌结账清台后，会话会移到这里只读保留，次日 04:00 自动清理。"
                  : "顾客扫码发消息后会出现在这里；点开某桌即可回复，仅本桌顾客可见。"}
              </Text>
              <View className="bg-muted/80 mt-5 rounded-full px-3 py-1">
                <Text className="text-muted-foreground text-[11px]">
                  聊天记录每日 04:00 清理已结束会话
                </Text>
              </View>
            </View>
          )
        }
      />
    </View>
  );
}