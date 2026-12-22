import { useCallback, useEffect, useRef, useState } from "react";
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, LayoutGrid, Radio, Send, Store } from "lucide-react-native";
import { NotificationBell } from "@/src/modules/notification/components/notification-bell";
import * as Haptics from "expo-haptics";
import { router, useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  SOCKET_EVENTS,
  type Announcement,
  type StoreChatGroups,
  type StoreChatMessage,
  type StoreChatMessageList,
} from "@restaurant/shared";
import type { QueryClient } from "@tanstack/react-query";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { readableMessage } from "@/src/core/http/errors";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { Screen } from "@/src/core/ui/screen";
import { connectStaffSocket, type RealtimeStatus } from "@/src/core/realtime/socket";
import { cn } from "@/lib/utils";
import { chatApi, chatKeys } from "../api";
import { useMarkChatRead } from "../hooks";
import { AnnouncementBanner } from "@/src/modules/announcement/components/announcement-banner";
import { AnnouncementDetailSheet } from "@/src/modules/announcement/components/announcement-detail-sheet";
import { ChatMessageBubble } from "../components/message-bubble";
import { NameAvatar } from "../components/name-avatar";
import { needsTimeDivider, newClientMsgId } from "../lib/format";

/**
 * 门店全员群（底部「门店」Tab 直达）——对讲机式即时沟通。
 *
 * 刻意不做成复杂 IM：没有群列表、建群、拉人、消息级已读回执、表情面板（只有「上次已读时间」算未读）；
 * 一个门店就是一个全员群（按 storeId 自动派生），点进底部「门店」就是本店全员频道：
 * - 顶部：门店名 + 在职人数 + 实时连接状态；
 * - 中间：消息流（文字头像 + 姓名 + 角色角标 + 气泡），新消息经 Socket 毫秒级到达；
 * - 底部：快捷短语一点即广播 + 输入框 + 大发送键，人人都会用。
 *
 * 数据全部来自真接口（GET /chat/store、GET /chat/messages、POST /chat/messages），
 * 不做本地假消息；总部账号未绑定门店且未指定门店时如实展示「暂无门店群」。
 *
 * 两种进入方式共用本页：
 * - 门店员工：底部首页 Tab 直进（embedded，不传 storeId，取账号所属门店）；
 * - 总部职能域：从群聊列表点进 `/chat/[storeId]`（栈页，embedded=false，带返回键，可跨店发言）。
 */
const QUICK_PHRASES = ["收到", "马上到", "需要支援", "稍等一下", "已处理"] as const;
const PAGE_SIZE = 50;

type ConnectionState = RealtimeStatus | "connecting";

const CONNECTION_META: Record<ConnectionState, { label: string; dot: string }> = {
  connecting: { label: "连接中", dot: "#F59E0B" },
  connected: { label: "实时", dot: "#12B76A" },
  reconnecting: { label: "重连中", dot: "#F59E0B" },
  disconnected: { label: "已离线", dot: "#B5BCC7" },
};

/** 同步总部首页群聊列表缓存的最新消息摘要（避免停在群聊页时列表摘要过期） */
function applyLastMessageToGroups(queryClient: QueryClient, message: StoreChatMessage) {
  queryClient.setQueryData<StoreChatGroups>(chatKeys.groups(), (prev) => {
    if (!prev) return prev;
    const index = prev.items.findIndex((item) => item.storeId === message.storeId);
    if (index < 0) return prev;
    const target = prev.items[index]!;
    if (target.lastMessage && target.lastMessage.createdAt > message.createdAt) return prev;
    const updated = {
      ...target,
      lastMessage: {
        id: message.id,
        senderName: message.senderName,
        senderRoles: message.senderRoles,
        content: message.content,
        createdAt: message.createdAt,
      },
    };
    const rest = prev.items.filter((_, i) => i !== index);
    return { ...prev, items: [updated, ...rest] };
  });
}

/** 幂等合并：同 id 或同 clientMsgId 视为同一条（替换乐观气泡 / 去重直达广播） */
function upsertMessage(list: StoreChatMessage[], incoming: StoreChatMessage): StoreChatMessage[] {
  const index = list.findIndex(
    (item) => item.id === incoming.id || item.clientMsgId === incoming.clientMsgId,
  );
  if (index < 0) return [...list, incoming];
  if (list[index] === incoming) return list;
  const next = [...list];
  next[index] = incoming;
  return next;
}

export function StoreChatScreen({
  storeId: storeIdProp,
  embedded = true,
}: {
  /** 指定门店群（总部从群聊列表进入 `/chat/[storeId]`）；不传取当前账号所属门店 */
  storeId?: string | null;
  /** 是否嵌在底部 Tab 里（true：底部给悬浮 Tab 栏让位；false：栈页，带返回键与底部安全区） */
  embedded?: boolean;
} = {}) {
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  const sessionStatus = useSessionStore((state) => state.status);
  const storeId = storeIdProp ?? user?.storeId ?? null;

  const [draft, setDraft] = useState("");
  const [openedAnnouncements, setOpenedAnnouncements] = useState<Announcement[]>([]);
  const [sendError, setSendError] = useState<string | null>(null);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [refreshing, setRefreshing] = useState(false);
  const [older, setOlder] = useState<StoreChatMessage[]>([]);
  const [olderHasMore, setOlderHasMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const listRef = useRef<FlatList<StoreChatMessage>>(null);
  const stickToBottom = useRef(true);

  // 已读上报：进群即清未读；停在群里收到别人新消息时合并 1 秒内的连发再报一次
  const { mutate: markChatRead } = useMarkChatRead();
  const focusedRef = useRef(true);
  const markReadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 群消息轻触感节流：不在群里时连发多条只在 3 秒窗口内振一次（对讲机式连发不麻手）
  const lastMessageHapticAt = useRef(0);

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      if (storeId) markChatRead(storeId);
      return () => {
        focusedRef.current = false;
        if (markReadTimer.current) {
          clearTimeout(markReadTimer.current);
          markReadTimer.current = null;
        }
      };
    }, [storeId, markChatRead]),
  );

  const messagesKey = chatKeys.messages(storeId ?? "none");
  const groupQuery = useQuery({
    queryKey: chatKeys.group(storeId ?? "none"),
    queryFn: () => chatApi.group(storeId as string),
    enabled: sessionStatus === "authenticated" && Boolean(storeId),
    staleTime: 60_000,
  });
  const messagesQuery = useQuery({
    queryKey: messagesKey,
    queryFn: () => chatApi.messages({ storeId: storeId as string, limit: PAGE_SIZE }),
    enabled: sessionStatus === "authenticated" && Boolean(storeId),
    staleTime: 15_000,
  });

  // 切换账号/门店时清掉上一家店的旧消息分页与错误残留
  useEffect(() => {
    setOlder([]);
    setOlderHasMore(null);
    setSendError(null);
    stickToBottom.current = true;
  }, [storeId]);

  // 实时通道：同店在线员工进连即在本店 Room，新消息通过 STORE_CHAT_MESSAGE 直达
  useEffect(() => {
    if (!storeId) return;
    const disconnect = connectStaffSocket({
      onStatus: (next) => setConnection(next),
      onEvent: (event, payload) => {
        if (event !== SOCKET_EVENTS.STORE_CHAT_MESSAGE) return;
        const message = payload as StoreChatMessage | null;
        if (!message || typeof message.id !== "string" || message.storeId !== storeId) return;
        queryClient.setQueryData<StoreChatMessageList>(chatKeys.messages(storeId), (prev) => {
          const base = prev ?? { messages: [], hasMore: false };
          return { ...base, messages: upsertMessage(base.messages, message) };
        });
        applyLastMessageToGroups(queryClient, message);

        // 自己发的消息不需要提示/上报（发送成功后本来就在群里看着）
        if (message.senderId === user?.id) return;
        if (focusedRef.current) {
          // 正停在群聊里：把已读推到此刻；连发多条只报一次（尾触发）
          if (markReadTimer.current) clearTimeout(markReadTimer.current);
          markReadTimer.current = setTimeout(() => {
            markReadTimer.current = null;
            markChatRead(storeId);
          }, 800);
        } else {
          // 停在别的 Tab / 别的页面：只给一次轻触感（不出声——群消息高频，声音留给系统推送的业务通知），
          // 3 秒内连发多条合并为一次；新消息已进消息流与未读角标
          const nowMs = Date.now();
          if (nowMs - lastMessageHapticAt.current >= 3_000) {
            lastMessageHapticAt.current = nowMs;
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
          }
        }
      },
    });
    return disconnect;
  }, [storeId, queryClient, user?.id, markChatRead]);

  const sendMutation = useMutation({
    mutationFn: (input: { storeId: string; content: string; clientMsgId: string }) =>
      chatApi.send(input),
    onSuccess: (saved, input) => {
      queryClient.setQueryData<StoreChatMessageList>(chatKeys.messages(input.storeId), (prev) => {
        const base = prev ?? { messages: [], hasMore: false };
        return { ...base, messages: upsertMessage(base.messages, saved) };
      });
      applyLastMessageToGroups(queryClient, saved);
    },
    onError: (error, input) => {
      // 发送失败：撤下乐观气泡，把原文还给输入框方便重发，并在输入框上方说明原因
      queryClient.setQueryData<StoreChatMessageList>(chatKeys.messages(input.storeId), (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          messages: prev.messages.filter((m) => m.clientMsgId !== input.clientMsgId),
        };
      });
      setSendError(readableMessage(error));
      setDraft((current) => (current ? current : input.content));
    },
  });

  const group = groupQuery.data;
  const baseMessages = messagesQuery.data?.messages ?? [];
  const list = older.length > 0 ? [...older, ...baseMessages] : baseMessages;
  const hasMore = olderHasMore ?? messagesQuery.data?.hasMore ?? false;
  const canSend = Boolean(group?.canSend);
  const trimmedDraft = draft.trim();
  const connectionMeta = CONNECTION_META[connection];
  const tabBarReserve = 64 + Math.max(insets.bottom, 10);

  const broadcast = (raw: string) => {
    const content = raw.trim();
    if (!content || !storeId || !user || !canSend) return;
    const clientMsgId = newClientMsgId();
    const optimistic: StoreChatMessage = {
      id: `pending-${clientMsgId}`,
      storeId,
      senderId: user.id,
      senderName: user.name,
      senderRoles: [...user.roles],
      content,
      clientMsgId,
      createdAt: new Date().toISOString(),
    };
    stickToBottom.current = true;
    queryClient.setQueryData<StoreChatMessageList>(chatKeys.messages(storeId), (prev) => {
      const base = prev ?? { messages: [], hasMore: false };
      return { ...base, messages: upsertMessage(base.messages, optimistic) };
    });
    setDraft("");
    setSendError(null);
    sendMutation.mutate({ storeId, content, clientMsgId });
  };

  const loadOlder = async () => {
    if (!storeId || loadingOlder || !hasMore) return;
    const oldest = list[0];
    if (!oldest) return;
    setLoadingOlder(true);
    try {
      const page = await chatApi.messages({
        storeId,
        before: oldest.createdAt,
        limit: PAGE_SIZE,
      });
      stickToBottom.current = false;
      setOlder((prev) => {
        const seen = new Set([...prev, ...baseMessages].map((m) => m.id));
        const fresh = page.messages.filter((m) => !seen.has(m.id));
        return [...fresh, ...prev];
      });
      setOlderHasMore(page.hasMore);
    } catch (error) {
      setSendError(readableMessage(error));
    } finally {
      setLoadingOlder(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      setOlder([]);
      setOlderHasMore(null);
      stickToBottom.current = true;
      await Promise.all([messagesQuery.refetch(), groupQuery.refetch()]);
    } finally {
      setRefreshing(false);
    }
  };

  const renderItem = ({ item, index }: { item: StoreChatMessage; index: number }) => {
    const prev = index > 0 ? list[index - 1] : null;
    return (
      <ChatMessageBubble
        message={item}
        own={item.senderId === user?.id}
        showTime={needsTimeDivider(prev?.createdAt ?? null, item.createdAt)}
        pending={item.id.startsWith("pending-")}
      />
    );
  };

  // 总部账号（未绑定门店）：没有门店群，如实展示原因与出口说明
  if (!storeId) {
    return (
      <Screen edges={["top", "left", "right"]} className="bg-background">
        <ScrollView contentContainerStyle={{ flexGrow: 1 }} className="flex-1">
          <View className="px-5 pb-4 pt-3">
            <Text className="text-foreground text-[28px] font-bold">门店</Text>
            <Text className="text-muted-foreground mt-1 text-[13px]">本店全员即时沟通频道</Text>
          </View>
          <View className="flex-1 items-center justify-center px-8 pb-24">
            <View className="bg-accent h-16 w-16 items-center justify-center rounded-3xl">
              <Icon as={Store} size={28} className="text-primary" />
            </View>
            <Text className="text-foreground mt-4 text-[17px] font-bold">总部账号未绑定门店</Text>
            <Text className="text-muted-foreground mt-1.5 text-center text-[13px] leading-5">
              门店群是本店全体员工的内部对讲频道，按门店自动建群，仅对本店在职员工开放。
              门店同事登录后即可在底部「门店」直接发言。
            </Text>
          </View>
        </ScrollView>
      </Screen>
    );
  }

  const headerName = group?.storeName ?? "门店群";
  const headerSubtitle = group ? `${group.memberCount} 人在职` : "本店全员频道";

  return (
    <Screen edges={["top", "left", "right"]} className="bg-background">
      <View className="flex-1 bg-background">
        {/* 顶部频道头：白底 + 底部细线（参考微信群聊标题结构；不放页面标签，把纵向空间留给消息区） */}
        <View className="bg-card border-border flex-row items-center gap-2.5 border-b px-4 pb-2.5 pt-2">
          {!embedded ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="返回"
              hitSlop={10}
              onPress={() => {
                if (router.canGoBack()) router.back();
                else router.replace("/");
              }}
              className="bg-muted h-8 w-8 items-center justify-center rounded-full active:opacity-80"
            >
              <Icon as={ChevronLeft} size={18} className="text-foreground" />
            </Pressable>
          ) : null}
          <NameAvatar name={headerName} size={38} />
          <View className="flex-1">
            <Text className="text-foreground text-[17px] font-semibold leading-6" numberOfLines={1}>
              {headerName}
            </Text>
            <Text className="text-muted-foreground text-[11px] leading-4" numberOfLines={1}>
              {headerSubtitle}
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
          <NotificationBell size={32} iconSize={16} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="工作台"
            onPress={() => router.push("/workbench")}
            className="bg-muted h-8 w-8 items-center justify-center rounded-full active:opacity-80"
          >
            <Icon as={LayoutGrid} size={16} className="text-foreground" />
          </Pressable>
        </View>

        {/* 群聊顶部悬浮公告条（管理后台发布，带时效；没有生效公告时不占位） */}
        <AnnouncementBanner onOpen={setOpenedAnnouncements} />

        <KeyboardAvoidingView
          className="flex-1"
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          {groupQuery.isLoading && !group ? (
            <LoadingState label="正在进入门店群…" />
          ) : groupQuery.isError && !group ? (
            <View className="flex-1 items-center justify-center px-6 pb-24">
              <InlineError message={readableMessage(groupQuery.error)} className="w-full" />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="重新加载门店群"
                onPress={() => void groupQuery.refetch()}
                className="bg-primary mt-4 rounded-full px-5 py-2.5 active:opacity-85"
              >
                <Text className="text-primary-foreground text-[14px] font-semibold">重新加载</Text>
              </Pressable>
            </View>
          ) : (
            <>
              <FlatList
                ref={listRef}
                data={list}
                keyExtractor={(item) => item.id}
                renderItem={renderItem}
                className="flex-1"
                contentContainerStyle={{
                  flexGrow: 1,
                  paddingHorizontal: 16,
                  paddingTop: 4,
                  paddingBottom: 16,
                }}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
                onScroll={(event) => {
                  const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
                  stickToBottom.current =
                    contentOffset.y + layoutMeasurement.height >= contentSize.height - 96;
                }}
                scrollEventThrottle={120}
                onContentSizeChange={() => {
                  if (stickToBottom.current) listRef.current?.scrollToEnd({ animated: false });
                }}
                refreshControl={
                  <RefreshControl
                    refreshing={refreshing}
                    onRefresh={() => void onRefresh()}
                    tintColor="#089151"
                  />
                }
                ListHeaderComponent={
                  hasMore ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="查看更早消息"
                      onPress={() => void loadOlder()}
                      disabled={loadingOlder}
                      className="mb-2 self-center rounded-full px-4 py-1.5 active:opacity-70"
                    >
                      <Text className="text-primary text-[12px] font-medium">
                        {loadingOlder ? "加载中…" : "查看更早消息"}
                      </Text>
                    </Pressable>
                  ) : undefined
                }
                ListEmptyComponent={
                  messagesQuery.isLoading ? (
                    <LoadingState label="加载消息…" className="flex-1" />
                  ) : messagesQuery.isError ? (
                    <View className="flex-1 items-center justify-center px-4">
                      <InlineError
                        message={readableMessage(messagesQuery.error)}
                        className="w-full"
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="重新加载消息"
                        onPress={() => void messagesQuery.refetch()}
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
                        <Icon as={Radio} size={28} className="text-primary" />
                      </View>
                      <Text className="text-foreground mt-4 text-[17px] font-bold">频道已就绪</Text>
                      <Text className="text-muted-foreground mt-1.5 text-center text-[13px] leading-5">
                        发一条消息，本店在线同事会立刻收到——像对讲机一样，全员同时听见。
                      </Text>
                      <View className="bg-muted/80 mt-5 flex-row items-center gap-1.5 rounded-full px-3 py-1">
                        <Icon as={Store} size={12} className="text-muted-foreground" />
                        <Text className="text-muted-foreground text-[11px]">
                          按门店自动建群 · 无需拉人
                        </Text>
                      </View>
                    </View>
                  )
                }
              />

              {group && !canSend ? (
                <View
                  style={{
                    paddingBottom: embedded ? tabBarReserve + 8 : Math.max(insets.bottom, 10) + 8,
                  }}
                  className="border-border/70 bg-card border-t px-5 pt-3"
                >
                  <Text className="text-muted-foreground text-center text-[12px] leading-5">
                    当前账号在本群为只读（非本店在职员工不能发言）。
                  </Text>
                </View>
              ) : (
                <View
                  style={{
                    paddingBottom: embedded ? tabBarReserve + 6 : Math.max(insets.bottom, 10) + 6,
                  }}
                  className="border-border/70 bg-card border-t px-3 pt-2.5"
                >
                  {sendError ? (
                    <Text className="text-destructive px-1 pb-1.5 text-[12px] leading-4">
                      {sendError}
                    </Text>
                  ) : null}

                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    keyboardShouldPersistTaps="handled"
                    contentContainerStyle={{ gap: 8, paddingBottom: 8, paddingHorizontal: 2 }}
                  >
                    {QUICK_PHRASES.map((phrase) => (
                      <Pressable
                        key={phrase}
                        accessibilityRole="button"
                        accessibilityLabel={`快捷发送：${phrase}`}
                        disabled={!canSend}
                        onPress={() => broadcast(phrase)}
                        className="bg-accent rounded-full px-3.5 py-1.5 active:opacity-70"
                      >
                        <Text className="text-primary text-[12px] font-medium">{phrase}</Text>
                      </Pressable>
                    ))}
                  </ScrollView>

                  <View className="flex-row items-end gap-2">
                    <TextInput
                      accessibilityLabel="门店群消息输入框"
                      value={draft}
                      onChangeText={(text) => {
                        setDraft(text);
                        if (sendError) setSendError(null);
                      }}
                      placeholder="全员广播，说点什么…"
                      placeholderTextColor="#9AA3AF"
                      maxLength={500}
                      multiline
                      editable={canSend}
                      className="border-border bg-background text-foreground max-h-[110px] min-h-[44px] flex-1 rounded-2xl border px-4 py-2.5 text-[15px]"
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="发送"
                      disabled={!trimmedDraft || !canSend}
                      onPress={() => broadcast(draft)}
                      className={cn(
                        "h-11 w-11 items-center justify-center rounded-full",
                        trimmedDraft && canSend ? "bg-primary active:opacity-85" : "bg-muted",
                      )}
                    >
                      <Icon
                        as={Send}
                        size={19}
                        className={
                          trimmedDraft && canSend
                            ? "text-primary-foreground"
                            : "text-muted-foreground"
                        }
                      />
                    </Pressable>
                  </View>
                </View>
              )}
            </>
          )}
        </KeyboardAvoidingView>
      </View>
      <AnnouncementDetailSheet
        items={openedAnnouncements}
        onClose={() => setOpenedAnnouncements([])}
      />
    </Screen>
  );
}
