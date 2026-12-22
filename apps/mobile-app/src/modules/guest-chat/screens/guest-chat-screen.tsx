import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentRef,
} from "react";
import {
  FlatList,
  Image as RNImage,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ArrowDown,
  Camera,
  ChevronLeft,
  Image as ImageIcon,
  Quote,
  Send,
  X,
} from "lucide-react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { peekAccessToken } from "@/src/core/auth/token-store";
import { env } from "@/src/core/config/env";
import { readableMessage } from "@/src/core/http/errors";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { Screen } from "@/src/core/ui/screen";
import { cn } from "@/lib/utils";
import { newMessageTap } from "@/src/modules/notification/lib/feedback";
import { needsTimeDivider } from "@/src/modules/chat/lib/format";
import { GuestChatBubble } from "../components/guest-chat-bubble";
import {
  useGuestChatScope,
  useMarkGuestChatRead,
  useStaffRealtimeStatus,
} from "../hooks/use-guest-chat";
import { useGuestChatImage } from "../hooks/use-guest-chat-image";
import { useGuestChatThread } from "../hooks/use-guest-chat-thread";
import {
  guestChatMessagePreview,
  guestChatSenderName,
  guestChatTableViewTitle,
  type GuestChatFeedMessage,
} from "../lib/format";
import { setActiveGuestChatSession } from "../lib/active-session";
import { resolveGuestChatMediaSource } from "../lib/media";
import { GUEST_CHAT_CONTENT_MAX, type GuestChatMessage } from "../types";

const QUICK_PHRASES = ["收到", "马上来", "请稍等", "好的"] as const;

const CONNECTION_META: Record<string, { label: string; dot: string }> = {
  connecting: { label: "连接中", dot: "#F59E0B" },
  connected: { label: "实时", dot: "#12B76A" },
  reconnecting: { label: "重连中", dot: "#F59E0B" },
  disconnected: { label: "已离线", dot: "#B5BCC7" },
};

/**
 * 单桌顾客对话页（`/guest-chat/[sessionId]`）。
 *
 * 回复目标由当前 sessionId 绑定，无全店广播入口；进入页面调用 /chat/guest/read 标已读。
 * 支持文本、图片（拍照/相册）、引用回复、快捷短语、乐观发送/失败重试、长按保存图片。
 */
export function GuestChatScreen() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    sessionId?: string | string[];
    tableName?: string;
    partySize?: string;
  }>();
  const sessionId = Array.isArray(params.sessionId)
    ? params.sessionId[0]
    : params.sessionId;
  const tableNameParam = typeof params.tableName === "string" ? params.tableName : null;
  const partySizeParam = Number(params.partySize) > 0 ? Number(params.partySize) : null;

  const [composerError, setComposerError] = useState<string | null>(null);
  const scope = useGuestChatScope();
  const thread = useGuestChatThread(sessionId, {
    tableName: tableNameParam,
    partySize: partySizeParam,
  });
  const { mutate: markRead } = useMarkGuestChatRead();
  const connection = useStaffRealtimeStatus();
  const { takePhoto, pickFromLibrary, saveImageToAlbum, savingId } =
    useGuestChatImage(setComposerError);

  const [draft, setDraft] = useState("");
  const [replyTarget, setReplyTarget] = useState<GuestChatMessage | null>(null);
  const [menuMessage, setMenuMessage] = useState<GuestChatFeedMessage | null>(null);
  const [previewImage, setPreviewImage] = useState<GuestChatFeedMessage | null>(null);
  const [pendingImage, setPendingImage] = useState<{
    uri: string;
    width: number;
    height: number;
  } | null>(null);
  const [imageSourceOpen, setImageSourceOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [newBelowCount, setNewBelowCount] = useState(0);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const listRef = useRef<FlatList<GuestChatFeedMessage>>(null);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const stickToBottom = useRef(true);
  const focusedRef = useRef(true);
  const markReadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastMessageKeyRef = useRef<string | null>(null);
  const lastHapticAtRef = useRef(0);

  // 切换桌台时重置滚动/已读节流状态
  useEffect(() => {
    stickToBottom.current = true;
    setNewBelowCount(0);
    setReplyTarget(null);
    setDraft("");
    setComposerError(null);
    setMenuMessage(null);
    setPreviewImage(null);
    setPendingImage(null);
    setImageSourceOpen(false);
    lastMessageKeyRef.current = null;
  }, [sessionId]);

  const scheduleMarkRead = useCallback(() => {
    if (!scope.enabled || !sessionId || thread.closed) return;
    if (markReadTimer.current) clearTimeout(markReadTimer.current);
    markReadTimer.current = setTimeout(() => {
      markReadTimer.current = null;
      if (focusedRef.current && sessionId) markRead(sessionId);
    }, 800);
  }, [markRead, scope.enabled, sessionId, thread.closed]);

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      setActiveGuestChatSession(sessionId ?? null);
      if (scope.enabled && sessionId && !thread.closed) markRead(sessionId);
      return () => {
        focusedRef.current = false;
        setActiveGuestChatSession(null);
        if (markReadTimer.current) {
          clearTimeout(markReadTimer.current);
          markReadTimer.current = null;
        }
      };
    }, [markRead, scope.enabled, sessionId, thread.closed]),
  );

  // 新消息到达：贴底时自动滚动；翻历史时显示「N 条新消息」并明显触感；停留本页时合并标已读
  const lastFeed = thread.feed[thread.feed.length - 1];
  useEffect(() => {
    if (!lastFeed) return;
    const key = `${lastFeed.id}|${lastFeed.clientMsgId}`;
    if (lastMessageKeyRef.current === key) return;
    const hadPrevious = lastMessageKeyRef.current !== null;
    lastMessageKeyRef.current = key;
    if (lastFeed.senderType !== "GUEST" || lastFeed.localStatus) return;
    if (!hadPrevious) {
      // 首屏已加载的顾客消息也补一次已读：可能是在进入页面后、首屏返回前到达的
      if (focusedRef.current) scheduleMarkRead();
      return;
    }

    if (!stickToBottom.current) {
      setNewBelowCount((count) => count + 1);
      const now = Date.now();
      if (now - lastHapticAtRef.current >= 3_000) {
        lastHapticAtRef.current = now;
        newMessageTap();
      }
    }
    if (focusedRef.current) scheduleMarkRead();
  }, [lastFeed, scheduleMarkRead]);

  const firstMessage = thread.serverMessages[0];
  const resolvedTableName = firstMessage?.tableName ?? tableNameParam;
  const resolvedPartySize = firstMessage?.partySize ?? partySizeParam;
  const headerTitle = guestChatTableViewTitle(resolvedTableName, resolvedPartySize);
  const connectionMeta = CONNECTION_META[connection] ?? CONNECTION_META.disconnected!;
  const errorText = composerError ?? thread.sendError;
  const trimmedDraft = draft.trim();

  const clearErrors = useCallback(() => {
    setComposerError(null);
    thread.clearSendError();
  }, [thread]);

  const scrollToLatest = useCallback((animated = true) => {
    stickToBottom.current = true;
    setNewBelowCount(0);
    requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated }));
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      clearErrors();
      stickToBottom.current = true;
      setNewBelowCount(0);
      await thread.messagesQuery.refetch();
    } finally {
      setRefreshing(false);
    }
  }, [clearErrors, thread.messagesQuery]);

  const performSendText = useCallback(
    async (raw: string, restoreDraftOnClosed: boolean) => {
      const content = raw.trim();
      if (!content || !sessionId || thread.closed) return;
      const target = replyTarget;
      if (restoreDraftOnClosed) setDraft("");
      setReplyTarget(null);
      setComposerError(null);
      thread.clearSendError();
      stickToBottom.current = true;
      setNewBelowCount(0);

      const result = await thread.sendText(content, target);
      if (!result.ok && result.closed) {
        if (restoreDraftOnClosed) setDraft(content);
        setReplyTarget(target);
      }
    },
    [replyTarget, sessionId, thread],
  );

  const handleSendDraft = () => {
    void performSendText(draft, true);
  };

  const handleQuickPhrase = (phrase: string) => {
    void performSendText(phrase, false);
  };

  const handlePickCamera = async () => {
    setImageSourceOpen(false);
    clearErrors();
    const photo = await takePhoto();
    if (photo) setPendingImage(photo);
  };

  const handlePickLibrary = async () => {
    setImageSourceOpen(false);
    clearErrors();
    const photo = await pickFromLibrary();
    if (photo) setPendingImage(photo);
  };

  const handleSendPickedImage = async () => {
    const photo = pendingImage;
    if (!photo || !sessionId || thread.closed) return;
    const target = replyTarget;
    setPendingImage(null);
    setReplyTarget(null);
    setComposerError(null);
    thread.clearSendError();
    stickToBottom.current = true;
    setNewBelowCount(0);
    const result = await thread.sendImage(photo, target);
    if (!result.ok && result.closed) setReplyTarget(target);
  };

  const handleRetryLocal = async (message: GuestChatFeedMessage) => {
    if (retryingId) return;
    setRetryingId(message.clientMsgId);
    setComposerError(null);
    thread.clearSendError();
    const result = await thread.retryLocal(message as Parameters<typeof thread.retryLocal>[0]);
    setRetryingId(null);
    if (!result.ok && result.closed && message.kind === "TEXT" && message.content) {
      setDraft(message.content);
    }
  };

  const handleLongPressMessage = (message: GuestChatFeedMessage) => {
    if (message.localStatus) return;
    if (thread.closed && message.kind !== "IMAGE") return;
    setMenuMessage(message);
  };

  const applyQuote = (message: GuestChatFeedMessage) => {
    setReplyTarget(message);
    setMenuMessage(null);
    setTimeout(() => inputRef.current?.focus(), 180);
  };

  const renderItem = ({
    item,
    index,
  }: {
    item: GuestChatFeedMessage;
    index: number;
  }) => {
    const prev = index > 0 ? thread.feed[index - 1] : null;
    return (
      <GuestChatBubble
        message={item}
        showTime={needsTimeDivider(prev?.createdAt ?? null, item.createdAt)}
        onPressImage={item.kind === "IMAGE" ? () => setPreviewImage(item) : undefined}
        onLongPress={() => handleLongPressMessage(item)}
        onRetry={
          item.localStatus === "failed" ? () => void handleRetryLocal(item) : undefined
        }
        retrying={retryingId === item.clientMsgId}
      />
    );
  };

  const previewSource = previewImage
    ? previewImage.localImageUri
      ? { uri: previewImage.localImageUri }
      : resolveGuestChatMediaSource(
          previewImage.media,
          env.apiBaseUrl,
          peekAccessToken(),
          "full",
        )
    : null;

  if (!scope.enabled) {
    return (
      <Screen edges={["top", "left", "right"]} className="bg-background">
        <View className="flex-1 items-center justify-center px-6">
          <View className="bg-muted h-14 w-14 items-center justify-center rounded-3xl">
            <Icon as={Quote} size={24} className="text-muted-foreground" />
          </View>
          <Text className="text-foreground mt-4 text-[16px] font-semibold">无顾客接待权限</Text>
          <Text className="text-muted-foreground mt-1.5 text-center text-[13px] leading-5">
            仅本店在职员工可以处理顾客消息；总部 / 财务 / 跨店账号不提供顾客接待入口。
          </Text>
          <Pressable
            onPress={() => {
              if (router.canGoBack()) router.back();
              else router.replace("/store");
            }}
            className="bg-primary mt-5 rounded-full px-5 py-2.5 active:opacity-85"
          >
            <Text className="text-primary-foreground text-[14px] font-semibold">返回</Text>
          </Pressable>
        </View>
      </Screen>
    );
  }

  if (!sessionId) {
    return (
      <Screen edges={["top", "left", "right"]} className="bg-background">
        <View className="flex-1 items-center justify-center px-6">
          <Text className="text-foreground text-[16px] font-semibold">会话不存在</Text>
          <Pressable
            onPress={() => router.back()}
            className="bg-primary mt-4 rounded-full px-5 py-2.5"
          >
            <Text className="text-primary-foreground text-[14px] font-semibold">返回</Text>
          </Pressable>
        </View>
      </Screen>
    );
  }

  return (
    <Screen edges={["top", "left", "right"]} className="bg-background">
      <View className="flex-1 bg-background">
        {/* 页头：桌号·人数 + 返回；仅本桌可见 */}
        <View className="bg-card border-border flex-row items-center gap-2.5 border-b px-4 pb-2.5 pt-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回顾客列表"
            hitSlop={10}
            onPress={() => {
              if (router.canGoBack()) router.back();
              else router.replace("/store");
            }}
            className="bg-muted h-8 w-8 items-center justify-center rounded-full active:opacity-80"
          >
            <Icon as={ChevronLeft} size={18} className="text-foreground" />
          </Pressable>
          <View className="flex-1">
            <Text className="text-foreground text-[17px] font-semibold leading-6" numberOfLines={1}>
              {headerTitle}
            </Text>
            <Text className="text-muted-foreground text-[11px] leading-4" numberOfLines={1}>
              {thread.closed ? "本桌已结束 · 只读记录" : "仅本桌可见 · 回复直达顾客 · 次日 04:00 清理"}
            </Text>
          </View>
          <View className="bg-muted flex-row items-center gap-1.5 rounded-full px-2.5 py-1">
            <View
              style={{
                backgroundColor: thread.closed ? "#B5BCC7" : connectionMeta.dot,
              }}
              className="h-1.5 w-1.5 rounded-full"
            />
            <Text className="text-muted-foreground text-[11px] font-medium">
              {thread.closed ? "已结束" : connectionMeta.label}
            </Text>
          </View>
        </View>

        {thread.closed ? (
          <View className="bg-muted/70 border-border/60 border-b px-4 py-2">
            <Text className="text-muted-foreground text-center text-[12px]">
              本桌已结束，当前为只读记录，无法继续回复
            </Text>
          </View>
        ) : null}

        <KeyboardAvoidingView
          className="flex-1"
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <View className="flex-1">
            <FlatList
              ref={listRef}
              data={thread.feed}
              keyExtractor={(item) =>
                `${item.localStatus ? "local" : "msg"}-${item.id || item.clientMsgId}`
              }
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
                const nearBottom =
                  contentOffset.y + layoutMeasurement.height >= contentSize.height - 96;
                stickToBottom.current = nearBottom;
                if (nearBottom) setNewBelowCount((count) => (count === 0 ? count : 0));
              }}
              scrollEventThrottle={120}
              onContentSizeChange={() => {
                if (stickToBottom.current) listRef.current?.scrollToEnd({ animated: false });
              }}
              refreshControl={appRefreshControl(refreshing, () => void onRefresh())}
              ListHeaderComponent={
                thread.hasMore ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="查看更早消息"
                    onPress={() => void thread.loadOlder()}
                    disabled={thread.loadingOlder}
                    className="mb-2 self-center rounded-full px-4 py-1.5 active:opacity-70"
                  >
                    <Text className="text-primary text-[12px] font-medium">
                      {thread.loadingOlder ? "加载中…" : "查看更早消息"}
                    </Text>
                  </Pressable>
                ) : undefined
              }
              ListEmptyComponent={
                thread.messagesQuery.isLoading ? (
                  <LoadingState label="加载对话…" className="flex-1" />
                ) : thread.messagesQuery.isError ? (
                  <View className="flex-1 items-center justify-center px-4">
                    <InlineError
                      message={readableMessage(thread.messagesQuery.error)}
                      className="w-full"
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="重新加载对话"
                      onPress={() => void thread.messagesQuery.refetch()}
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
                      <Icon as={Quote} size={26} className="text-primary" />
                    </View>
                    <Text className="text-foreground mt-4 text-[17px] font-bold">
                      暂无消息记录
                    </Text>
                    <Text className="text-muted-foreground mt-1.5 text-center text-[13px] leading-5">
                      回复会直接发到本桌顾客；顾客只能在「本桌」看到这条对话。
                      {"\n"}已结束会话仅当日保留，次日 04:00 自动清理。
                    </Text>
                  </View>
                )
              }
            />

            {newBelowCount > 0 ? (
              <View
                pointerEvents="box-none"
                style={{ position: "absolute", left: 0, right: 0, bottom: 12 }}
                className="items-center"
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`有新消息，下方共 ${newBelowCount} 条，点击查看`}
                  onPress={() => scrollToLatest(true)}
                  style={Platform.select({
                    ios: {
                      shadowColor: "#0F172A",
                      shadowOpacity: 0.16,
                      shadowRadius: 10,
                      shadowOffset: { width: 0, height: 4 },
                    },
                    android: { elevation: 6 },
                  })}
                  className="border-border bg-card flex-row items-center gap-1.5 rounded-full border px-3.5 py-2 active:opacity-85"
                >
                  <Icon as={ArrowDown} size={14} className="text-primary" />
                  <Text className="text-primary text-[12px] font-semibold">
                    {newBelowCount > 99 ? "99+" : newBelowCount} 条新消息
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </View>

          {thread.closed ? (
            <View
              style={{ paddingBottom: Math.max(insets.bottom, 10) + 8 }}
              className="border-border/70 bg-card border-t px-5 pt-3"
            >
              <Text className="text-muted-foreground text-center text-[12px] leading-5">
                本桌已结束，无法继续回复。
              </Text>
            </View>
          ) : (
            <View
              style={{ paddingBottom: Math.max(insets.bottom, 10) + 4 }}
              className="border-border/70 bg-card border-t px-3 pt-2.5"
            >
              {errorText ? (
                <Text className="text-destructive px-1 pb-1.5 text-[12px] leading-4">
                  {errorText}
                </Text>
              ) : null}

              {replyTarget ? (
                <View className="bg-muted/80 mb-2 flex-row items-center gap-2 rounded-xl px-3 py-1.5">
                  <Icon as={Quote} size={13} className="text-primary" />
                  <Text
                    className="text-muted-foreground flex-1 text-[11.5px] leading-4"
                    numberOfLines={1}
                  >
                    回复 {guestChatSenderName(replyTarget)}：
                    {guestChatMessagePreview(replyTarget)}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="取消引用"
                    hitSlop={8}
                    onPress={() => setReplyTarget(null)}
                  >
                    <Icon as={X} size={14} className="text-muted-foreground" />
                  </Pressable>
                </View>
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
                    accessibilityLabel={`快捷回复：${phrase}`}
                    disabled={!sessionId || thread.closed}
                    onPress={() => handleQuickPhrase(phrase)}
                    className="bg-accent rounded-full px-3.5 py-1.5 active:opacity-70"
                  >
                    <Text className="text-primary text-[12px] font-medium">{phrase}</Text>
                  </Pressable>
                ))}
              </ScrollView>

              <View className="flex-row items-end gap-2">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="发送图片"
                  accessibilityHint="可选择拍照或从相册选择一张图片"
                  disabled={thread.closed}
                  onPress={() => setImageSourceOpen(true)}
                  className="bg-accent h-11 w-11 items-center justify-center rounded-full active:opacity-80"
                >
                  <Icon as={ImageIcon} size={19} className="text-primary" />
                </Pressable>
                <TextInput
                  ref={inputRef}
                  accessibilityLabel="回复顾客输入框"
                  value={draft}
                  onChangeText={(text) => {
                    setDraft(text);
                    if (errorText) clearErrors();
                  }}
                  placeholder="回复本桌顾客…"
                  placeholderTextColor="#9AA3AF"
                  maxLength={GUEST_CHAT_CONTENT_MAX}
                  multiline
                  editable={!thread.closed}
                  className="border-border bg-background text-foreground max-h-[110px] min-h-[44px] flex-1 rounded-2xl border px-4 py-2.5 text-[15px]"
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="发送回复"
                  disabled={!trimmedDraft || thread.closed}
                  onPress={handleSendDraft}
                  className={cn(
                    "h-11 w-11 items-center justify-center rounded-full",
                    trimmedDraft && !thread.closed ? "bg-primary active:opacity-85" : "bg-muted",
                  )}
                >
                  <Icon
                    as={Send}
                    size={19}
                    className={
                      trimmedDraft && !thread.closed
                        ? "text-primary-foreground"
                        : "text-muted-foreground"
                    }
                  />
                </Pressable>
              </View>
            </View>
          )}
        </KeyboardAvoidingView>
      </View>

      {/* 图片选择来源 */}
      <Modal
        visible={imageSourceOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setImageSourceOpen(false)}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭图片选择"
          onPress={() => setImageSourceOpen(false)}
          className="flex-1 justify-end bg-black/45"
        >
          <Pressable
            onPress={(event) => event.stopPropagation()}
            style={{ paddingBottom: Math.max(insets.bottom, 12) + 8 }}
            className="bg-card rounded-t-3xl px-4 pt-3"
          >
            <View className="bg-border mb-3 h-1 w-10 self-center rounded-full" />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="拍照"
              onPress={() => void handlePickCamera()}
              className="bg-accent flex-row items-center justify-center gap-2 rounded-2xl py-3.5 active:opacity-80"
            >
              <Icon as={Camera} size={18} className="text-primary" />
              <Text className="text-primary text-[15px] font-semibold">拍照</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="从相册选择"
              onPress={() => void handlePickLibrary()}
              className="bg-accent mt-2 flex-row items-center justify-center gap-2 rounded-2xl py-3.5 active:opacity-80"
            >
              <Icon as={ImageIcon} size={18} className="text-primary" />
              <Text className="text-primary text-[15px] font-semibold">从相册选择</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="取消"
              onPress={() => setImageSourceOpen(false)}
              className="mt-2 items-center rounded-2xl py-3.5 active:opacity-70"
            >
              <Text className="text-foreground text-[15px]">取消</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      {/* 发送前预览（拍照/选图后确认才上传） */}
      <Modal
        visible={Boolean(pendingImage)}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setPendingImage(null)}
      >
        <View className="flex-1 bg-black">
          <View
            style={{ paddingTop: Math.max(insets.top, 12) + 8 }}
            className="flex-row items-center justify-between px-4 pb-3"
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="取消发送图片"
              onPress={() => setPendingImage(null)}
              className="h-10 w-10 items-center justify-center rounded-full bg-white/10 active:opacity-75"
            >
              <Icon as={X} size={22} className="text-white" />
            </Pressable>
            <Text className="text-[15px] font-semibold text-white">发送图片</Text>
            <View className="h-10 w-10" />
          </View>
          {pendingImage ? (
            <RNImage
              source={{ uri: pendingImage.uri }}
              resizeMode="contain"
              style={{ width: "100%", flex: 1 }}
            />
          ) : (
            <View className="flex-1" />
          )}
          <View
            style={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
            className="flex-row items-center justify-center gap-4 px-5 pt-4"
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="取消"
              onPress={() => setPendingImage(null)}
              className="flex-1 items-center justify-center rounded-full border border-white/25 py-3 active:opacity-75"
            >
              <Text className="text-[15px] font-semibold text-white">取消</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="发送图片"
              onPress={() => void handleSendPickedImage()}
              className="bg-primary flex-1 items-center justify-center rounded-full py-3 active:opacity-85"
            >
              <Text className="text-primary-foreground text-[15px] font-semibold">发送</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* 消息长按菜单：引用 / 保存图片 */}
      <Modal
        visible={Boolean(menuMessage)}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setMenuMessage(null)}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭消息菜单"
          onPress={() => setMenuMessage(null)}
          className="flex-1 justify-end bg-black/45"
        >
          <Pressable
            onPress={(event) => event.stopPropagation()}
            style={{ paddingBottom: Math.max(insets.bottom, 12) + 8 }}
            className="bg-card rounded-t-3xl px-4 pt-3"
          >
            <View className="bg-border mb-3 h-1 w-10 self-center rounded-full" />
            {menuMessage && !thread.closed ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="引用这条消息"
                onPress={() => applyQuote(menuMessage)}
                className="bg-accent flex-row items-center justify-center gap-2 rounded-2xl py-3.5 active:opacity-80"
              >
                <Icon as={Quote} size={17} className="text-primary" />
                <Text className="text-primary text-[15px] font-semibold">引用</Text>
              </Pressable>
            ) : null}
            {menuMessage?.kind === "IMAGE" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="保存到手机相册"
                disabled={Boolean(savingId)}
                onPress={() => {
                  const target = menuMessage;
                  setMenuMessage(null);
                  if (target) void saveImageToAlbum(target);
                }}
                className={cn(
                  "bg-accent items-center rounded-2xl py-3.5 active:opacity-80",
                  !thread.closed && "mt-2",
                )}
              >
                <Text className="text-primary text-[15px] font-semibold">
                  {savingId ? "正在保存…" : "保存到手机相册"}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="取消"
              onPress={() => setMenuMessage(null)}
              className="mt-2 items-center rounded-2xl py-3.5 active:opacity-70"
            >
              <Text className="text-foreground text-[15px]">取消</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      {/* 图片全屏预览 */}
      <Modal
        visible={Boolean(previewImage)}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setPreviewImage(null)}
      >
        <View className="flex-1 bg-black">
          <View
            style={{ paddingTop: Math.max(insets.top, 12) + 8 }}
            className="flex-row items-center justify-between px-4 pb-3"
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭图片预览"
              onPress={() => setPreviewImage(null)}
              className="h-10 w-10 items-center justify-center rounded-full bg-white/10 active:opacity-75"
            >
              <Icon as={X} size={22} className="text-white" />
            </Pressable>
            <Text className="text-[15px] font-semibold text-white">图片</Text>
            <View className="h-10 w-10" />
          </View>
          {previewSource ? (
            <RNImage
              source={previewSource}
              resizeMode="contain"
              style={{ width: "100%", flex: 1 }}
            />
          ) : (
            <View className="flex-1 items-center justify-center">
              <Text className="text-[13px] text-white/70">图片不可用</Text>
            </View>
          )}
          {previewImage && previewImage.kind === "IMAGE" ? (
            <View
              style={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
              className="items-center px-5 pt-4"
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="保存到手机相册"
                disabled={Boolean(savingId)}
                onPress={() => {
                  const target = previewImage;
                  setPreviewImage(null);
                  if (target) void saveImageToAlbum(target);
                }}
                className="rounded-full border border-white/25 px-6 py-2.5 active:opacity-75"
              >
                <Text className="text-[14px] font-semibold text-white">
                  {savingId ? "正在保存…" : "保存到手机相册"}
                </Text>
              </Pressable>
            </View>
          ) : (
            <View style={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }} />
          )}
        </View>
      </Modal>
    </Screen>
  );
}
