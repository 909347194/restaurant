import { useCallback, useEffect, useRef, useState, type ComponentRef } from "react";
import {
  FlatList,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { Image } from "expo-image";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ChevronLeft,
  LayoutGrid,
  Radio,
  RefreshCw,
  Store,
  X,
} from "lucide-react-native";
import { NotificationBell } from "@/src/modules/notification/components/notification-bell";
import { newMessageTap } from "@/src/modules/notification/lib/feedback";
import { router, useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeyboardVisible } from "@/src/core/ui/use-keyboard-visible";
import { ScreenKeyboardAvoidingView } from "@/src/core/ui/keyboard-avoiding-view";
import {
  SOCKET_CLIENT_EVENTS,
  SOCKET_EVENTS,
  type Announcement,
  type StoreChatGroups,
  type StoreChatImageOriginalPayload,
  type StoreChatMessage,
  type StoreChatMessageList,
  type StoreChatVoiceMessage,
  type StoreChatVoiceSendAck,
} from "@restaurant/shared";
import type { QueryClient } from "@tanstack/react-query";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { env } from "@/src/core/config/env";
import { readableMessage } from "@/src/core/http/errors";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { Screen } from "@/src/core/ui/screen";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { Toast, useToast } from "@/src/core/ui/toast";
import {
  connectStaffSocket,
  emitStaffSocketWithAck,
  type RealtimeStatus,
} from "@/src/core/realtime/socket";
import { chatApi, chatKeys } from "../api";
import { useMarkChatRead } from "../hooks";
import { AnnouncementBanner } from "@/src/modules/announcement/components/announcement-banner";
import { AnnouncementDetailSheet } from "@/src/modules/announcement/components/announcement-detail-sheet";
import { ChatComposer } from "../components/chat-composer";
import { ChatMessageBubble } from "../components/message-bubble";
import { ImageViewerModal } from "../components/image-viewer-modal";
import { NameAvatar } from "../components/name-avatar";
import { VoiceRecordingOverlay } from "../components/voice-recording-overlay";
import {
  isImageMessage,
  mergeChatFeed,
  pendingLocalMessages,
  resolveChatMediaUrl,
  upsertVoiceMessage,
  type ChatFeedItem,
  type StoreChatLocalMessage,
} from "../lib/chat-media";
import { needsTimeDivider, newClientMsgId } from "../lib/format";
import { usePersistentDraft } from "../hooks/use-persistent-draft";
import { prepareChatImageFileForUpload } from "../lib/image-prepare";
import {
  enqueueOriginalUpload,
  getOriginalUploadTask,
  resumeOriginalUploadQueue,
  retryOriginalUpload,
  subscribeOriginalUpload,
} from "../lib/original-upload-queue";
import { useChatImageActions, type CapturedPhoto } from "../hooks/use-chat-image";
import { useVoicePlayback } from "../hooks/use-voice-playback";
import {
  useVoiceRecorder,
  type RecordedVoicePayload,
} from "../hooks/use-voice-recorder";

/**
 * 门店全员群（底部「首页」Tab 直达；总部从群聊列表进入）——对讲机式即时沟通。
 *
 * 刻意不做成复杂 IM：没有群列表、建群、拉人、消息级已读回执、表情面板（只有「上次已读时间」算未读）；
 * 一个门店就是一个全员群（按 storeId 自动派生），门店员工打开首页就是本店全员频道：
 * - 顶部：门店名 + 在职人数 + 实时连接状态；
 * - 中间：消息流（文字头像 + 姓名 + 角色角标 + 气泡），新消息经 Socket 毫秒级到达；
 * - 底部：快捷短语一点即广播 + 输入框 + 大发送键，人人都会用。
 *
 * 数据全部来自真接口（GET /chat/store、GET /chat/messages、POST /chat/messages、POST /chat/images/binary），
 * 不做本地假消息；总部账号未绑定门店且未指定门店时如实展示「暂无门店群」。
 *
 * 媒体消息（参考微信）：
 * - 文字/图片落库，默认保留 90 天（定时任务清理消息与图片文件）；
 * - 输入栏为微信式设计：左侧麦克风/键盘切换语音，语音模式「按住 说话」松开发送、上滑取消；
 *   文字模式长按输入框同样发语音（只经 Socket 瞬时广播、不落库，刷新/重进群聊即消失）；
 *   语音仅由页面遮罩/按钮触发，不会聚焦输入框，因此发送/取消语音都不会唤起键盘；
 * - 右侧「＋」展开照片/拍摄面板：选图或拍照 → 预览 → 发送（客户端压缩 JPEG 后上传）；
 * - 点击图片全屏放大（捏合/双击缩放），长按或预览页底部保存到手机相册，结果只用 Toast 提示。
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
  const normalized = normalizeMessage(incoming);
  const index = list.findIndex(
    (item) => item.id === normalized.id || item.clientMsgId === normalized.clientMsgId,
  );
  if (index < 0) return [...list, normalized];
  if (list[index] === normalized) return list;
  const next = [...list];
  next[index] = normalized;
  return next;
}

/** 根据群聊接口返回补齐旧缓存里缺失字段（防御热更新期间旧缓存没有 kind/imageUrl） */
function normalizeMessage(message: StoreChatMessage): StoreChatMessage {
  return {
    ...message,
    kind: message.kind ?? "TEXT",
    imageUrl: message.imageUrl ?? null,
    imageWidth: message.imageWidth ?? null,
    imageHeight: message.imageHeight ?? null,
    originalUrl: message.originalUrl ?? null,
  originalStatus: message.originalStatus ?? (message.originalUrl ? "READY" : "NONE"),
  };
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
  const keyboardVisible = useKeyboardVisible();
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  const sessionStatus = useSessionStore((state) => state.status);
  const storeId = storeIdProp ?? user?.storeId ?? null;

  const draftStorageKey = user?.id && storeId ? `u:${user.id}:s:${storeId}` : null;
  const { value: draft, setValue: setDraft, clear: clearDraft } = usePersistentDraft(draftStorageKey);
  /** 未确认/发送失败待重试的本地文字/图片消息（会话内保留，服务端回声到达后自动去重） */
  const [outbox, setOutbox] = useState<StoreChatLocalMessage[]>([]);
  /** 发送失败的语音（保留气泡可重试，直到重试成功或切店/离开） */
  const [voiceFailures, setVoiceFailures] = useState<Record<string, RecordedVoicePayload>>({});
  const inFlightRef = useRef<Set<string>>(new Set());
  const sendTapGuardRef = useRef(false);
  const [openedAnnouncements, setOpenedAnnouncements] = useState<Announcement[]>([]);
  const [sendError, setSendError] = useState<string | null>(null);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [refreshing, setRefreshing] = useState(false);
  /** 用户上滑阅读历史时，下方新到的消息条数（微信式「N 条新消息 ↓」） */
  const [newBelowCount, setNewBelowCount] = useState(0);
  const [older, setOlder] = useState<StoreChatMessage[]>([]);
  const [olderHasMore, setOlderHasMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  /** 语音对讲仅存内存（不落库）：按当前群会话保留，切店/离开页面即消失 */
  const [voiceMessages, setVoiceMessages] = useState<StoreChatVoiceMessage[]>([]);
  /** 拍照/选图后的预览图（确认发送前不压缩、不上传） */
  const [pendingPhoto, setPendingPhoto] = useState<CapturedPhoto | null>(null);
  /** 长按图片弹出的操作菜单目标 */
  const [imageMenu, setImageMenu] = useState<StoreChatMessage | null>(null);
  /** 点击图片放大预览的目标 */
  const [previewImage, setPreviewImage] = useState<StoreChatMessage | null>(null);
  const { message: toastMessage, show: showToast, hide: hideToast } = useToast();

  const listRef = useRef<FlatList<ChatFeedItem>>(null);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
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
  const group = groupQuery.data;
  const canSend = Boolean(group?.canSend);

  // 语音播放：同一时间只播一条，点另一条自动切换；播放错误复用输入区上方提示条
  const {
    playingId,
    toggle: toggleVoice,
    stop: stopVoice,
  } = useVoicePlayback((message) => setSendError(message));

  /**
   * 发语音（不落库）：先插入内存乐观气泡 → 通过现有门店群 Socket 发送 → 服务端鉴权后
   * 只向同店其他在线连接广播并 ack 回服务端消息 id/时间；失败保留气泡可点击重试（不丢录音）。
   */
  const deliverVoice = useCallback(
    async (optimistic: StoreChatVoiceMessage, recorded: RecordedVoicePayload) => {
      if (!storeId || inFlightRef.current.has(optimistic.clientMsgId)) return;
      inFlightRef.current.add(optimistic.clientMsgId);
      stickToBottom.current = true;
      setNewBelowCount(0);
      setSendError(null);
      setVoiceFailures((prev) => {
        if (!(optimistic.clientMsgId in prev)) return prev;
        const next = { ...prev };
        delete next[optimistic.clientMsgId];
        return next;
      });
      setVoiceMessages((prev) => upsertVoiceMessage(prev, optimistic));
      try {
        const ack = await emitStaffSocketWithAck<StoreChatVoiceSendAck>(
          SOCKET_CLIENT_EVENTS.STORE_CHAT_VOICE_SEND,
          {
            storeId,
            clientMsgId: optimistic.clientMsgId,
            durationMs: recorded.durationMs,
            mimeType: recorded.mimeType,
            audioBase64: recorded.audioBase64,
          },
        );
        if (!ack?.ok) throw new Error(ack?.error || "语音发送失败");
        const confirmed: StoreChatVoiceMessage = {
          ...optimistic,
          id: ack.id ?? optimistic.id,
          createdAt: ack.createdAt ?? optimistic.createdAt,
        };
        setVoiceMessages((prev) => upsertVoiceMessage(prev, confirmed));
      } catch {
        setVoiceFailures((prev) => ({ ...prev, [optimistic.clientMsgId]: recorded }));
        setVoiceMessages((prev) =>
          prev.map((item) =>
            item.clientMsgId === optimistic.clientMsgId ? optimistic : item,
          ),
        );
      } finally {
        inFlightRef.current.delete(optimistic.clientMsgId);
      }
    },
    [storeId],
  );

  const sendVoice = useCallback(
    (recorded: RecordedVoicePayload) => {
      if (!storeId || !user || !canSend) {
        setSendError("当前账号暂无在本店群发言的权限");
        return;
      }
      const clientMsgId = newClientMsgId();
      const optimistic: StoreChatVoiceMessage = {
        id: `pending-${clientMsgId}`,
        storeId,
        senderId: user.id,
        senderName: user.name,
        senderRoles: [...user.roles],
        clientMsgId,
        createdAt: new Date().toISOString(),
        durationMs: recorded.durationMs,
        mimeType: recorded.mimeType,
        audioBase64: recorded.audioBase64,
      };
      if (inFlightRef.current.has(clientMsgId)) return;
      setSendError(null);
      setVoiceMessages((prev) => upsertVoiceMessage(prev, optimistic));
      void deliverVoice(optimistic, recorded);
    },
    [storeId, user, canSend, deliverVoice],
  );

  const retryVoice = useCallback(
    (message: StoreChatVoiceMessage) => {
      const payload = voiceFailures[message.clientMsgId];
      if (!payload) return;
      void deliverVoice(message, payload);
    },
    [voiceFailures, deliverVoice],
  );

  const handleBeforeVoiceStart = useCallback(() => {
    stopVoice();
    inputRef.current?.blur();
    Keyboard.dismiss();
  }, [stopVoice]);

  const {
    phase: voicePhase,
    durationMs: voiceDurationMs,
    willCancel: voiceWillCancel,
    handlePressIn: handleVoicePressIn,
    handlePressMove: handleVoicePressMove,
    handlePressOut: handleVoicePressOut,
    cancel: cancelVoice,
  } = useVoiceRecorder({
    enabled: canSend && Boolean(storeId),
    onRecorded: (payload) => {
      void sendVoice(payload);
    },
    // 录音提示走 Toast 轻提示（不再占用输入框上方的红色错误文案），语气更柔和、不打断输入
    onError: (message) => {
      showToast(message === "说话时间太短" ? "说话时间太短，按住多说一会儿再松开" : message);
    },
    onBeforeStart: handleBeforeVoiceStart,
  });

  /** 拍照 / 相册选图 + 保存相册（权限申请均在各自动作触发时进行，不提前打扰用户） */
  const {
    takePhoto,
    pickFromLibrary,
    saveImageToAlbum,
    savingImageId,
  } = useChatImageActions((message) => setSendError(message));

  /** 保存图片到相册：成功/失败都用 Toast 轻提示，不再弹确认框 */
  const handleSaveImage = useCallback(
    async (message: StoreChatMessage) => {
      const outcome = await saveImageToAlbum(message);
      if (outcome) showToast(outcome.message);
    },
    [saveImageToAlbum, showToast],
  );

  // 切换账号/门店时清掉上一家店的旧消息分页、语音内存消息、预览/菜单与错误残留
  useEffect(() => {
    stopVoice();
    cancelVoice();
    setOlder([]);
    setOlderHasMore(null);
    setSendError(null);
    setNewBelowCount(0);
    setVoiceMessages([]);
    setPendingPhoto(null);
    setImageMenu(null);
    setPreviewImage(null);
    setOutbox([]);
    setVoiceFailures({});
    inFlightRef.current.clear();
    hideToast();
    stickToBottom.current = true;
  }, [storeId, stopVoice, cancelVoice, hideToast]);

  const scrollToLatest = useCallback((animated = true) => {
    stickToBottom.current = true;
    setNewBelowCount(0);
    requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated }));
  }, []);

  // 键盘弹出压缩消息区后，若原本就在看最新消息，保持在底部，不让最后几条被输入栏挡住
  useEffect(() => {
    if (!keyboardVisible) return undefined;
    const timer = setTimeout(() => {
      if (stickToBottom.current) listRef.current?.scrollToEnd({ animated: false });
    }, 80);
    return () => clearTimeout(timer);
  }, [keyboardVisible]);

  /** 更新缓存中某条图片消息的 originalUrl（原图后台上传完成 / 收到静默就绪事件） */
  const patchMessageOriginal = useCallback(
    (targetStoreId: string, messageId: string, originalUrl: string) => {
      queryClient.setQueryData<StoreChatMessageList>(
        chatKeys.messages(targetStoreId),
        (prev) =>
          prev
            ? {
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === messageId
                    ? { ...normalizeMessage(m), originalUrl, originalStatus: "READY" as const }
                    : m,
                ),
              }
            : prev,
      );
      setOlder((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? { ...normalizeMessage(m), originalUrl, originalStatus: "READY" as const }
            : m,
        ),
      );
      setImageMenu((prev) =>
        prev && prev.id === messageId
          ? { ...prev, originalUrl, originalStatus: "READY" as const }
          : prev,
      );
      setPreviewImage((prev) =>
        prev && prev.id === messageId
          ? { ...prev, originalUrl, originalStatus: "READY" as const }
          : prev,
      );
    },
    [queryClient],
  );

  // 原图补传队列：启动恢复 + 订阅状态变化（失败/就绪更新气泡，回前台继续补传）
  const [, setOriginalUploadTick] = useState(0);
  useEffect(() => {
    const unsubscribe = subscribeOriginalUpload((event) => {
      if (event.status === "ready" && event.originalUrl) {
        const task = getOriginalUploadTask(event.messageId);
        patchMessageOriginal(task?.storeId ?? storeId ?? "", event.messageId, event.originalUrl);
      }
      setOriginalUploadTick((tick) => tick + 1);
    });
    void resumeOriginalUploadQueue();
    return unsubscribe;
  }, [patchMessageOriginal, storeId]);

  // 实时通道：同店在线员工进连即在本店 Room，新消息通过 STORE_CHAT_MESSAGE 直达；
  // 语音对讲走 STORE_CHAT_VOICE 瞬时广播（不落库，只进内存消息流）。
  useEffect(() => {
    if (!storeId) return;

    /** 别人发来的新消息（文字/图片/语音共用）：新消息提示、已读上报与震动 */
    const notifyIncoming = (message: { senderId: string }) => {
      // 自己发的消息不需要提示/上报（发送成功后本来就在群里看着）
      if (message.senderId === user?.id) return;

      // 上滑翻历史时新消息落在屏幕下方：不抢滚动位置，累计条数并在输入框上方给微信式提示；
      // 回到贴底位置后由 onScroll 自动清零。
      if (!stickToBottom.current) {
        setNewBelowCount((count) => count + 1);
      }

      // 正停在群聊里：把已读推到此刻；连发多条只报一次（尾触发）。
      // 如果正在翻历史（未贴底），新消息在下方看不到，同样给一次更明显的震动。
      if (focusedRef.current) {
        if (markReadTimer.current) clearTimeout(markReadTimer.current);
        markReadTimer.current = setTimeout(() => {
          markReadTimer.current = null;
          markChatRead(storeId);
        }, 800);
      }

      // 不在群聊页：会话已由全局 socket 收到，未读角标别再等 30 秒轮询
      if (!focusedRef.current) {
        void queryClient.invalidateQueries({ queryKey: chatKeys.unread() });
        void queryClient.invalidateQueries({ queryKey: chatKeys.groups() });
      }

      // 不在群里，或正在群里向上翻历史：给一次明显震动（不出声——群消息高频，
      // 声音留给系统推送的业务通知）；3 秒内连发多条合并为一次，避免麻手。
      if (!focusedRef.current || !stickToBottom.current) {
        const nowMs = Date.now();
        if (nowMs - lastMessageHapticAt.current >= 3_000) {
          lastMessageHapticAt.current = nowMs;
          newMessageTap();
        }
      }
    };

    const disconnect = connectStaffSocket({
      onStatus: (next) => setConnection(next),
      onEvent: (event, payload) => {
        if (event === SOCKET_EVENTS.STORE_CHAT_MESSAGE) {
          const message = payload as StoreChatMessage | null;
          if (!message || typeof message.id !== "string" || message.storeId !== storeId) return;
          queryClient.setQueryData<StoreChatMessageList>(chatKeys.messages(storeId), (prev) => {
            const base = prev ?? { messages: [], hasMore: false };
            return { ...base, messages: upsertMessage(base.messages, message) };
          });
          applyLastMessageToGroups(queryClient, message);
          notifyIncoming(message);
          return;
        }
        if (event === SOCKET_EVENTS.STORE_CHAT_IMAGE_ORIGINAL) {
          const original = payload as StoreChatImageOriginalPayload | null;
          if (
            !original ||
            original.storeId !== storeId ||
            typeof original.messageId !== "string" ||
            typeof original.originalUrl !== "string"
          ) {
            return;
          }
          // 原图补传完成：静默更新缓存，不触发新消息提示/未读/震动
          patchMessageOriginal(storeId, original.messageId, original.originalUrl);
          return;
        }
        if (event === SOCKET_EVENTS.STORE_CHAT_VOICE) {
          const voice = payload as StoreChatVoiceMessage | null;
          if (
            !voice ||
            typeof voice.id !== "string" ||
            voice.storeId !== storeId ||
            typeof voice.audioBase64 !== "string" ||
            typeof voice.durationMs !== "number"
          ) {
            return;
          }
          setVoiceMessages((prev) => upsertVoiceMessage(prev, voice));
          notifyIncoming(voice);
        }
      },
    });
    return disconnect;
  }, [storeId, queryClient, user?.id, markChatRead, patchMessageOriginal]);

  /**
   * 原图后台补传（不阻塞消息发送）：
   * 聊天首屏只上传压缩图用于展示；发送成功后把本机原图二进制后台上传，成功后把 originalUrl 补进缓存，
   * 其他人长按保存时即可拿到原图。失败静默降级：发送端保留本机原图可存，接收端保存压缩图兜底。
   */
  const uploadImageOriginalInBackground = useCallback(
    async (message: StoreChatMessage, input: { clientMsgId: string; photo: CapturedPhoto }) => {
      // 原图先复制到文档目录并入持久队列：失败自动退避重试，App 重启可恢复
      await enqueueOriginalUpload({
        messageId: message.id,
        storeId: message.storeId,
        clientMsgId: input.clientMsgId,
        sourceUri: input.photo.uri,
      });
    },
    [],
  );

  const patchOutbox = useCallback(
    (clientMsgId: string, patch: Partial<StoreChatLocalMessage>) => {
      setOutbox((prev) =>
        prev.map((item) =>
          item.clientMsgId === clientMsgId ? { ...item, ...patch } : item,
        ),
      );
    },
    [],
  );

  const removeOutbox = useCallback((clientMsgId: string) => {
    setOutbox((prev) => prev.filter((item) => item.clientMsgId !== clientMsgId));
  }, []);

  /** 发送一条本地文字/图片消息：成功后替换为服务端消息；失败保留气泡并允许原地重试（同 clientMsgId 幂等） */
  const deliverOutbox = useCallback(
    async (local: StoreChatLocalMessage) => {
      if (!storeId || inFlightRef.current.has(local.clientMsgId)) return;
      inFlightRef.current.add(local.clientMsgId);
      patchOutbox(local.clientMsgId, { localStatus: "sending", localError: null });
      try {
        if (local.kind === "IMAGE") {
          const localUri = local.imageUrl;
          if (!localUri) throw new Error("图片已失效，请重新选择");
          const prepared = await prepareChatImageFileForUpload(
            localUri,
            local.imageWidth ?? 0,
            local.imageHeight ?? 0,
          );
          const saved = await chatApi.sendImageBinary({
            storeId,
            clientMsgId: local.clientMsgId,
            uri: prepared.uri,
            width: prepared.width,
            height: prepared.height,
            hasOriginal: true,
          });
          // 发送端在服务端原图就绪前先用本机原图 URI 作为 originalUrl，长按保存可立即存原图
          const merged = saved.originalUrl
            ? saved
            : {
                ...saved,
                originalUrl: localUri,
                originalStatus: "PENDING" as const,
              };
          queryClient.setQueryData<StoreChatMessageList>(
            chatKeys.messages(storeId),
            (prev) => {
              const base = prev ?? { messages: [], hasMore: false };
              return { ...base, messages: upsertMessage(base.messages, merged) };
            },
          );
          applyLastMessageToGroups(queryClient, saved);
          removeOutbox(local.clientMsgId);
          setSendError(null);
          void uploadImageOriginalInBackground(saved, {
            clientMsgId: local.clientMsgId,
            photo: {
              uri: localUri,
              width: local.imageWidth ?? 0,
              height: local.imageHeight ?? 0,
            },
          });
        } else {
          const saved = await chatApi.send({
            storeId,
            content: local.content,
            clientMsgId: local.clientMsgId,
          });
          queryClient.setQueryData<StoreChatMessageList>(
            chatKeys.messages(storeId),
            (prev) => {
              const base = prev ?? { messages: [], hasMore: false };
              return { ...base, messages: upsertMessage(base.messages, saved) };
            },
          );
          applyLastMessageToGroups(queryClient, saved);
          removeOutbox(local.clientMsgId);
          setSendError(null);
        }
      } catch (error) {
        patchOutbox(local.clientMsgId, {
          localStatus: "failed",
          localError: readableMessage(error),
        });
      } finally {
        inFlightRef.current.delete(local.clientMsgId);
      }
    },
    [storeId, queryClient, patchOutbox, removeOutbox, uploadImageOriginalInBackground],
  );

  const retryOutboxItem = useCallback(
    (clientMsgId: string) => {
      const item = outbox.find((entry) => entry.clientMsgId === clientMsgId);
      if (!item || item.localStatus !== "failed") return;
      void deliverOutbox(item);
    },
    [outbox, deliverOutbox],
  );

  const baseMessages = messagesQuery.data?.messages ?? [];
  const textMessages = older.length > 0 ? [...older, ...baseMessages] : baseMessages;
  const localPending = pendingLocalMessages(textMessages, outbox);
  const feed = mergeChatFeed([...textMessages, ...localPending], voiceMessages);
  const hasMore = olderHasMore ?? messagesQuery.data?.hasMore ?? false;
  const trimmedDraft = draft.trim();
  const connectionMeta = CONNECTION_META[connection];
  const tabBarReserve = 64 + Math.max(insets.bottom, 10);
  const showVoiceOverlay =
    voicePhase === "starting" || voicePhase === "recording" || voicePhase === "finishing";

  const broadcast = (raw: string) => {
    const content = raw.trim();
    if (!content || !storeId || !user || !canSend) return;
    // 防止同一帧连点「发送」产生两条重复消息（草稿清空后立即放行）
    if (sendTapGuardRef.current) return;
    sendTapGuardRef.current = true;
    setTimeout(() => {
      sendTapGuardRef.current = false;
    }, 150);
    const clientMsgId = newClientMsgId();
    const optimistic: StoreChatLocalMessage = {
      id: `pending-${clientMsgId}`,
      storeId,
      senderId: user.id,
      senderName: user.name,
      senderRoles: [...user.roles],
      kind: "TEXT",
      content,
      imageUrl: null,
      imageWidth: null,
      imageHeight: null,
      originalUrl: null,
      clientMsgId,
      createdAt: new Date().toISOString(),
      localStatus: "sending",
      localError: null,
    };
    stickToBottom.current = true;
    setNewBelowCount(0);
    clearDraft();
    setSendError(null);
    setOutbox((prev) => [...prev, optimistic]);
    void deliverOutbox(optimistic);
  };

  /** 点相机按钮：先停掉正在播放的语音，再申请相机权限并打开系统相机；返回后进入预览 */
  const handleTakePhoto = async () => {
    if (!canSend) return;
    stopVoice();
    const photo = await takePhoto();
    if (photo) setPendingPhoto(photo);
  };

  /** ＋ 面板「照片」：先停掉正在播放的语音，再申请相册权限并选一张图；返回后进入预览 */
  const handlePickLibrary = async () => {
    if (!canSend) return;
    stopVoice();
    const photo = await pickFromLibrary();
    if (photo) setPendingPhoto(photo);
  };

  /** 预览页点「重拍」：先关掉旧预览，再打开相机；取消拍照则保持关闭 */
  const retakePhoto = async () => {
    setPendingPhoto(null);
    const photo = await takePhoto();
    if (photo) setPendingPhoto(photo);
  };

  /** 预览页点「发送」：先插本地图片乐观气泡 → 压缩 JPEG 后上传 → 成功替换为服务端 URL */
  const sendPhoto = (photo: CapturedPhoto) => {
    if (!storeId || !user || !canSend) return;
    const clientMsgId = newClientMsgId();
    const optimistic: StoreChatLocalMessage = {
      id: `pending-${clientMsgId}`,
      storeId,
      senderId: user.id,
      senderName: user.name,
      senderRoles: [...user.roles],
      kind: "IMAGE",
      content: "[图片]",
      imageUrl: photo.uri,
      imageWidth: photo.width || null,
      imageHeight: photo.height || null,
      originalUrl: photo.uri,
      originalStatus: "PENDING",
      clientMsgId,
      createdAt: new Date().toISOString(),
      localStatus: "sending",
      localError: null,
    };
    stickToBottom.current = true;
    setNewBelowCount(0);
    setPendingPhoto(null);
    setSendError(null);
    setOutbox((prev) => [...prev, optimistic]);
    void deliverOutbox(optimistic);
  };

  const loadOlder = async () => {
    if (!storeId || loadingOlder || !hasMore) return;
    // 分页游标必须用最早一条「已落库」消息（语音只在内存，不能当服务端游标，否则会跳过文字消息）
    const oldestText = textMessages[0];
    if (!oldestText) return;
    setLoadingOlder(true);
    try {
      const page = await chatApi.messages({
        storeId,
        before: oldestText.createdAt,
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
      setNewBelowCount(0);
      await Promise.all([messagesQuery.refetch(), groupQuery.refetch()]);
    } finally {
      setRefreshing(false);
    }
  };

  // 网络/实时连接恢复：自动补发失败的文字与图片（同一 clientMsgId 幂等；语音体积大留用户手动重试）
  const prevConnectionRef = useRef<ConnectionState>("connecting");
  useEffect(() => {
    const prev = prevConnectionRef.current;
    prevConnectionRef.current = connection;
    if (connection !== "connected" || prev === "connected") return;
    for (const item of outbox) {
      if (item.localStatus === "failed") void deliverOutbox(item);
    }
  }, [connection, outbox, deliverOutbox]);

  const keyExtractor = useCallback((item: ChatFeedItem) => `${item.feedKind}-${item.id}`, []);

  const renderItem = useCallback(({ item, index }: { item: ChatFeedItem; index: number }) => {
    const prev = index > 0 ? feed[index - 1] : null;
    const message = item.message;
    const pending = item.id.startsWith("pending-");
    const local =
      item.feedKind === "text"
        ? outbox.find((entry) => entry.clientMsgId === message.clientMsgId)
        : undefined;
    const voiceMessage = item.feedKind === "voice" ? item.message : null;
    const voiceFailed = voiceMessage ? Boolean(voiceFailures[voiceMessage.clientMsgId]) : false;
    const localStatus =
      item.feedKind === "text"
        ? (local?.localStatus ?? null)
        : voiceFailed
          ? ("failed" as const)
          : null;
    const onRetrySend =
      item.feedKind === "text"
        ? local?.localStatus === "failed"
          ? () => retryOutboxItem(local.clientMsgId)
          : undefined
        : voiceMessage && voiceFailed
          ? () => retryVoice(voiceMessage)
          : undefined;
    return (
      <ChatMessageBubble
        message={message}
        own={message.senderId === user?.id}
        showTime={needsTimeDivider(prev?.createdAt ?? null, item.createdAt)}
        pending={pending}
        localStatus={localStatus}
        onRetrySend={onRetrySend}
        localError={local?.localError ?? null}
        playingVoice={item.feedKind === "voice" && playingId === item.id}
        onPressVoice={
          item.feedKind === "voice" && !pending ? () => void toggleVoice(item.message) : undefined
        }
        onPressImage={
          item.feedKind === "text" && isImageMessage(item.message)
            ? () => setPreviewImage(item.message)
            : undefined
        }
        onLongPressImage={
          item.feedKind === "text" && isImageMessage(item.message)
            ? () => setImageMenu(item.message)
            : undefined
        }
        originalUploadState={(() => {
          if (item.feedKind !== "text") return null;
          const m = item.message;
          if (m.senderId !== user?.id || !isImageMessage(m)) return null;
          const task = getOriginalUploadTask(m.id);
          if (task) return task.status === "failed" ? ("failed" as const) : ("uploading" as const);
          if (m.originalStatus === "READY") return "ready" as const;
          if (m.originalStatus === "PENDING") return "uploading" as const;
          return null;
        })()}
        onRetryOriginalUpload={
          item.feedKind === "text"
            ? () => void retryOriginalUpload(item.message.id)
            : undefined
        }
      />
    );
  }, [feed, outbox, user?.id, playingId, retryOutboxItem, retryVoice, toggleVoice, voiceFailures]);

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

        <ScreenKeyboardAvoidingView className="flex-1">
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
              <View className="flex-1">
                <FlatList
                  ref={listRef}
                  data={feed}
                  keyExtractor={keyExtractor}
                  renderItem={renderItem}
                  initialNumToRender={12}
                  maxToRenderPerBatch={10}
                  windowSize={9}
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
                    // 用户自己回到底部后，新的消息已经看到了，收起「N 条新消息」提示
                    if (nearBottom) setNewBelowCount((count) => (count === 0 ? count : 0));
                  }}
                  scrollEventThrottle={120}
                  onContentSizeChange={() => {
                    if (stickToBottom.current) listRef.current?.scrollToEnd({ animated: false });
                  }}
                  refreshControl={appRefreshControl(refreshing, () => void onRefresh())}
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
                        <Text className="text-foreground mt-4 text-[17px] font-bold">
                          频道已就绪
                        </Text>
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

                {/* 微信式新消息提示：固定在消息列表底部、输入区正上方，不抢当前阅读位置 */}
                {newBelowCount > 0 ? (
                  <View
                    pointerEvents="box-none"
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      bottom: showVoiceOverlay ? 132 : 12,
                    }}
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

                {/* 语音录制浮层：麦克风呼吸光环 + 声波条 + 计时进度；上滑越界整体变红提示松开取消 */}
                {showVoiceOverlay ? (
                  <VoiceRecordingOverlay
                    phase={voicePhase}
                    durationMs={voiceDurationMs}
                    willCancel={voiceWillCancel}
                  />
                ) : null}
              </View>

              {group && !canSend ? (
                <View
                  style={{
                    // 键盘弹出时安全区/Tab 栏都被键盘盖住，只留 8pt 呼吸位，避免输入区与键盘之间出现空隙
                    paddingBottom: keyboardVisible
                      ? 8
                      : embedded
                        ? tabBarReserve + 8
                        : Math.max(insets.bottom, 10) + 8,
                  }}
                  className="border-border/70 bg-card border-t px-5 pt-3"
                >
                  <Text className="text-muted-foreground text-center text-[12px] leading-5">
                    当前账号在本群为只读（非本店在职员工不能发言）。
                  </Text>
                </View>
              ) : (
                <ChatComposer
                  inputRef={inputRef}
                  value={draft}
                  onChangeText={(text) => {
                    setDraft(text);
                    if (sendError) setSendError(null);
                  }}
                  onSend={() => broadcast(draft)}
                  canSend={Boolean(trimmedDraft) && canSend}
                  editable={canSend}
                  placeholder="发送消息或长按发送语音"
                  maxLength={500}
                  inputAccessibilityLabel="门店群消息输入框"
                  inputAccessibilityHint="点按输入文字；长按开始录语音，松开发送，上滑取消"
                  paddingBottom={
                    keyboardVisible
                      ? 8
                      : embedded
                        ? tabBarReserve + 6
                        : Math.max(insets.bottom, 10) + 6
                  }
                  errorText={sendError}
                  quickPhrases={QUICK_PHRASES}
                  quickPhraseA11yPrefix="快捷发送"
                  quickPhrasesDisabled={!canSend}
                  onQuickPhrase={(phrase) => broadcast(phrase)}
                  onPickLibrary={() => void handlePickLibrary()}
                  onTakePhoto={() => void handleTakePhoto()}
                  voice={{
                    phase: voicePhase,
                    willCancel: voiceWillCancel,
                    onPressIn: handleVoicePressIn,
                    onPressMove: handleVoicePressMove,
                    onPressOut: handleVoicePressOut,
                  }}
                />
              )}
            </>
          )}
        </ScreenKeyboardAvoidingView>
      </View>
      {/* 拍照预览（参考微信：拍照后先整屏预览，可重拍/取消/发送；确认发送才压缩上传） */}
      <Modal
        visible={Boolean(pendingPhoto)}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setPendingPhoto(null)}
      >
        <View className="flex-1 bg-black">
          <View
            style={{ paddingTop: Math.max(insets.top, 12) + 8 }}
            className="flex-row items-center justify-between px-4 pb-3"
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="取消发送图片"
              onPress={() => setPendingPhoto(null)}
              className="h-10 w-10 items-center justify-center rounded-full bg-white/10 active:opacity-75"
            >
              <Icon as={X} size={22} className="text-white" />
            </Pressable>
            <Text className="text-[15px] font-semibold text-white">发送图片</Text>
            <View className="h-10 w-10" />
          </View>
          {pendingPhoto ? (
            <Image
              source={{ uri: pendingPhoto.uri }}
              contentFit="contain"
              cachePolicy="memory"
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
              accessibilityLabel="重拍"
              onPress={() => void retakePhoto()}
              className="flex-1 flex-row items-center justify-center gap-2 rounded-full border border-white/25 py-3 active:opacity-75"
            >
              <Icon as={RefreshCw} size={17} className="text-white" />
              <Text className="text-[15px] font-semibold text-white">重拍</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="发送图片"
              onPress={() => {
                if (pendingPhoto) sendPhoto(pendingPhoto);
              }}
              className="bg-primary flex-1 items-center justify-center rounded-full py-3 active:opacity-85"
            >
              <Text className="text-primary-foreground text-[15px] font-semibold">发送</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* 长按图片操作菜单（参考微信：长按图片弹出「保存到手机相册」） */}
      <Modal
        visible={Boolean(imageMenu)}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setImageMenu(null)}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭图片菜单"
          onPress={() => setImageMenu(null)}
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
              accessibilityLabel="保存到手机相册"
              disabled={Boolean(savingImageId)}
              onPress={() => {
                const target = imageMenu;
                setImageMenu(null);
                if (target) void handleSaveImage(target);
              }}
              className="bg-accent items-center rounded-2xl py-3.5 active:opacity-80"
            >
              <Text className="text-primary text-[15px] font-semibold">
                {savingImageId ? "正在保存…" : "保存到手机相册"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="取消"
              onPress={() => setImageMenu(null)}
              className="mt-2 items-center rounded-2xl py-3.5 active:opacity-70"
            >
              <Text className="text-foreground text-[15px]">取消</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      {/* 点击图片放大预览（全屏，可捏合/双击缩放；保存只用 Toast 提示） */}
      <ImageViewerModal
        visible={Boolean(previewImage)}
        source={(() => {
          if (!previewImage) return null;
          const uri = resolveChatMediaUrl(
            previewImage.originalUrl ?? previewImage.imageUrl,
            env.apiBaseUrl,
          );
          return uri ? { uri } : null;
        })()}
        onClose={() => setPreviewImage(null)}
        onSave={
          previewImage
            ? () => {
                void handleSaveImage(previewImage);
              }
            : undefined
        }
        saving={Boolean(previewImage && savingImageId === previewImage.id)}
        toastMessage={toastMessage}
        insetTop={insets.top}
        insetBottom={insets.bottom}
      />

      <AnnouncementDetailSheet
        items={openedAnnouncements}
        onClose={() => setOpenedAnnouncements([])}
      />

      {/* 页面级轻提示（长按菜单保存图片成功/失败等） */}
      <Toast
        message={toastMessage}
        bottom={(embedded ? tabBarReserve : Math.max(insets.bottom, 10)) + 96}
      />
    </Screen>
  );
}
