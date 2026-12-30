import { useCallback, useEffect, useState } from "react";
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
import type { GuestChatChannel, GuestChatThreadSummary } from "../types";

const CONNECTION_META: Record<string, { label: string; dot: string }> = {
  connecting: { label: "连接中", dot: "#F59E0B" },
  connected: { label: "实时", dot: "#12B76A" },
  reconnecting: { label: "重连中", dot: "#F59E0B" },
  disconnected: { label: "已离线", dot: "#B5BCC7" },
};

/**
 * 门店页「顾客」列：顶部「在店桌聊 / 门店咨询」渠道切换 + 「接待中 / 已结束」筛选的桌台线程列表。
 *
 * - 渠道由 StoreHubScreen 受控（横滑在「在店桌聊 ↔ 门店咨询」间切换），此处不再重复维护渠道状态；
 * - 接待中：OPEN/SETTLED 且有消息，待回复优先 + 最近消息倒序，未读/待回复只统计这一列；
 * - 已结束：当天尚未被 04:00 sweep 清理的只读会话，按关闭时间倒序，灰化展示；
 * - 顶部不放待回复汇总卡片，避免占用移动端首屏高度；数量已在渠道 Tab 与每条会话上展示；
 * - 实时连接正常时不占空间，只有连接中/重连中/离线才显示一条紧凑提示；
 * - 不嵌 SafeArea（由 StoreHubScreen 统一处理）；不在这里标已读，进入对话页才 POST /chat/guest/read。
 */
export function GuestThreadList({
  embedded = true,
  channel,
  onChannelChange,
}: {
  embedded?: boolean;
  channel: GuestChatChannel;
  onChannelChange: (channel: GuestChatChannel) => void;
}) {
  const query = useGuestChatOverview();
  const connection = useStaffRealtimeStatus();
  const [refreshing, setRefreshing] = useState(false);
  const [segment, setSegment] = useState<"active" | "closed">("active");

  // 横滑或点击切换到另一个渠道时，回到该渠道默认的「接待中」筛选
  useEffect(() => {
    setSegment("active");
  }, [channel]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await query.refetch();
    } finally {
      setRefreshing(false);
    }
  }, [query]);

  const isInquiry = channel === "INQUIRY";
  const { active: activeThreads, closed: closedThreads } = splitGuestChatThreads(query.data, channel);
  const threads = isInquiry
    ? [...activeThreads, ...closedThreads]
    : segment === "active"
      ? activeThreads
      : closedThreads;
  const errorText = query.error ? readableMessage(query.error) : null;
  const connectionMeta = CONNECTION_META[connection] ?? CONNECTION_META.disconnected!;

  const openThread = (thread: GuestChatThreadSummary) => {
    router.push({
      pathname: "/guest-chat/[sessionId]",
      params: {
        sessionId: thread.sessionId,
        tableName: thread.tableName,
        partySize: thread.partySize > 0 ? String(thread.partySize) : "",
        channel: isInquiry ? "inquiry" : "table",
      },
    });
  };

  const renderItem = ({ item }: { item: GuestChatThreadSummary }) => {
    const last = item.lastMessage;
    const preview = guestChatThreadPreview(last);
    const prefix = last ? guestChatThreadSenderPrefix(last.senderType) : "";
    const isClosed = item.state === "CLOSED";
    const unreadBadge = isClosed ? null : guestChatThreadUnreadBadge(item.unreadCount);
    const tableCode = isInquiry ? "咨" : item.tableName.replace(/桌$/, "");
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`打开${isInquiry ? item.tableName : guestChatTableLabel(item.tableName)}顾客${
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
              {isInquiry ? item.tableName : guestChatTableViewTitle(item.tableName, item.partySize)}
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
        {/* 一级渠道：本页主切换，用白色卡片承托 + 淡绿选中底，和顶部透明下划线 Tab、下方筛选芯片区分开 */}
        <View className="border-border/70 bg-card mb-2 flex-row rounded-2xl border p-1">
          {(
            [
              { key: "TABLE", label: "在店桌聊", count: query.data?.threads?.length ?? 0 },
              {
                key: "INQUIRY",
                label: "门店咨询",
                count: query.data?.inquiryThreads?.length ?? 0,
              },
            ] as const
          ).map((option) => {
            const selected = channel === option.key;
            return (
              <Pressable
                key={option.key}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={`${option.label}，${option.count} 个会话`}
                onPress={() => {
                  if (selected) {
                    setSegment("active");
                    return;
                  }
                  onChannelChange(option.key);
                  setSegment("active");
                }}
                className={cn(
                  "flex-1 flex-row items-center justify-center gap-1.5 rounded-xl py-2.5 active:opacity-80",
                  selected ? "bg-accent" : "bg-transparent",
                )}
              >
                <Text
                  className={cn(
                    "text-[15px]",
                    selected ? "text-primary font-semibold" : "text-muted-foreground font-medium",
                  )}
                >
                  {option.label}
                </Text>
                <View
                  className={cn(
                    "h-[18px] min-w-[18px] items-center justify-center rounded-full px-1",
                    selected ? "bg-primary" : "bg-muted",
                  )}
                >
                  <Text
                    className={cn(
                      "text-[10px] font-bold leading-4",
                      selected ? "text-primary-foreground" : "text-muted-foreground",
                    )}
                  >
                    {option.count}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>

        {connection !== "connected" ? (
          <View className="border-warning/30 bg-warning/10 mb-2 flex-row items-center gap-1.5 rounded-lg border px-2.5 py-1.5">
            <View
              style={{ backgroundColor: connectionMeta.dot }}
              className="h-1.5 w-1.5 rounded-full"
            />
            <Text className="text-warning flex-1 text-[11px] font-medium">
              {connection === "connecting"
                ? "正在连接实时消息…"
                : `实时消息${connectionMeta.label}，可下拉刷新`}
            </Text>
          </View>
        ) : null}

        {!isInquiry ? (
          /* 二级筛选：只是当前渠道内的范围过滤，收成轻量文字芯片，不再用一套和渠道一样的分段控件 */
          <View className="mb-0.5 flex-row items-center justify-between gap-2 px-0.5">
            <Text className="text-muted-foreground text-[11px] font-medium">会话状态</Text>
            <View className="flex-row items-center gap-1.5">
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
                      "flex-row items-center gap-1 rounded-full border px-2.5 py-1 active:opacity-75",
                      selected
                        ? "border-border/70 bg-card"
                        : "border-transparent bg-transparent",
                    )}
                  >
                    {selected ? (
                      <View className="bg-primary h-1.5 w-1.5 rounded-full" />
                    ) : null}
                    <Text
                      className={cn(
                        "text-[12px]",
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
                        selected
                          ? "text-primary font-semibold"
                          : "text-muted-foreground/80",
                      )}
                    >
                      {option.count}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}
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
            <LoadingState
              label={isInquiry ? "正在读取门店咨询…" : "正在读取顾客消息…"}
              className="flex-1"
            />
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
                {isInquiry
                  ? "暂无门店咨询"
                  : segment === "closed"
                    ? "暂无已结束会话"
                    : "暂无顾客消息"}
              </Text>
              <Text className="text-muted-foreground mt-1.5 text-center text-[13px] leading-5">
                {isInquiry
                  ? "顾客在扫码前点击「联系门店」发起订座、包间或菜单咨询后会出现在这里；点开即可回复，仅本店当前门店可见。"
                  : segment === "closed"
                    ? "本桌结账清台后，会话会移到这里只读保留，次日 04:00 自动清理。"
                    : "顾客扫码发消息后会出现在这里；点开某桌即可回复，仅本桌顾客可见。"}
              </Text>
              <View className="bg-muted/80 mt-5 rounded-full px-3 py-1">
                <Text className="text-muted-foreground text-[11px]">
                  {isInquiry ? "门店咨询保留 30 天，多门店互不可见" : "聊天记录每日 04:00 清理已结束会话"}
                </Text>
              </View>
            </View>
          )
        }
      />
    </View>
  );
}