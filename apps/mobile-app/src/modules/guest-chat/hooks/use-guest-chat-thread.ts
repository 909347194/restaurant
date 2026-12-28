import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { readableMessage } from "@/src/core/http/errors";
import { guestChatApi, guestChatKeys } from "../api";
import {
  applyOwnGuestChatReplyToOverview,
  buildGuestChatReplyPreview,
  isGuestChatTimelineStale,
  isTableSessionClosedError,
  markGuestChatMessagesClosed,
  markGuestChatThreadClosed,
  mergeGuestChatFeed,
  newGuestChatClientMsgId,
  normalizeGuestChatMessage,
  normalizeGuestChatMessagesPage,
  sortGuestChatMessages,
  upsertGuestChatMessage,
  type GuestChatFeedMessage,
} from "../lib/format";
import { prepareGuestChatImageFile } from "../lib/media";
import {
  GUEST_CHAT_CONTENT_MAX,
  GUEST_CHAT_PAGE_SIZE,
  type GuestChatChannel,
  type GuestChatLocalMessage,
  type GuestChatMessage,
  type GuestChatMessagesPage,
  type GuestChatOverview,
  type SendGuestChatMessageInput,
} from "../types";
import { useGuestChatMessages, useGuestChatScope } from "./use-guest-chat";

export interface GuestChatSendResult {
  ok: boolean;
  closed?: boolean;
  error?: string;
}

export interface GuestChatImageInput {
  uri: string;
  width: number;
  height: number;
}

/**
 * 单桌顾客对话的本地状态与发送编排：
 * - 服务端消息查询 + 本地历史翻页（优先 beforeSeq 游标）；
 * - 业务日/resetEpoch 变化（04:00 sweep / 服务重启）时丢弃 older 缓存与未确认 outbox；
 * - outbox 乐观消息（文本/图片共用），失败保留重试，已关闭回滚；
 * - 同 clientMsgId 幂等：HTTP 返回与 Socket 广播统一 upsert 去重；
 * - 员工自己回复成功后同步 overview 摘要（清待回复，不增未读）。
 */
export function useGuestChatThread(
  sessionId: string | undefined,
  meta?: { tableName?: string | null; partySize?: number | null },
  channel: GuestChatChannel = "TABLE",
) {
  const queryClient = useQueryClient();
  const { user, storeId } = useGuestChatScope();
  const isInquiry = channel === "INQUIRY";

  const [outbox, setOutbox] = useState<GuestChatLocalMessage[]>([]);
  const [older, setOlder] = useState<GuestChatMessage[]>([]);
  const [olderHasMore, setOlderHasMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [closedByError, setClosedByError] = useState(false);

  const messagesQuery = useGuestChatMessages(sessionId, channel);

  const metaTableName =
    messagesQuery.data?.messages[0]?.tableName ??
    meta?.tableName ??
    (isInquiry ? "门店访客" : "本桌");
  const metaPartySize =
    messagesQuery.data?.messages[0]?.partySize ?? meta?.partySize ?? null;

  useEffect(() => {
    setOutbox([]);
    setOlder([]);
    setOlderHasMore(null);
    setLoadingOlder(false);
    setSendError(null);
    setClosedByError(false);
  }, [sessionId]);

  // 服务端业务日/resetEpoch 变化（04:00 sweep 清空或服务重启）后丢弃本地已翻页缓存
  const timelineRef = useRef<{ dayKey?: string | null; resetEpoch?: number | null } | null>(null);
  useEffect(() => {
    const page = messagesQuery.data;
    if (!page) return;
    if (isGuestChatTimelineStale(timelineRef.current, page)) {
      setOlder([]);
      setOlderHasMore(null);
      setOutbox([]);
    }
    timelineRef.current = { dayKey: page.dayKey, resetEpoch: page.resetEpoch };
  }, [messagesQuery.data]);

  // 最新页为空（新的一天尚无消息 / 被 sweep 清理）：同步丢弃本地 older 缓存，回到空态
  useEffect(() => {
    const page = messagesQuery.data;
    if (!page || page.messages.length > 0) return;
    setOlder((prev) => (prev.length > 0 ? [] : prev));
    setOlderHasMore(null);
  }, [messagesQuery.data]);

  // 关闭态在当前会话内保持粘性：轮询/聚焦重拉替换缓存后也不会把输入框重新放开
  useEffect(() => {
    if (messagesQuery.data?.closed) setClosedByError(true);
  }, [messagesQuery.data?.closed]);

  const closed = closedByError || Boolean(messagesQuery.data?.closed);

  const allServerMessages = useMemo(() => {
    const latest = messagesQuery.data?.messages ?? [];
    const byId = new Map<string, GuestChatMessage>();
    for (const message of [...older, ...latest]) {
      const normalized = normalizeGuestChatMessage(message, {
        sessionId,
        tableName: metaTableName,
        partySize: metaPartySize,
      });
      byId.set(normalized.id, normalized);
    }
    return sortGuestChatMessages([...byId.values()]);
  }, [metaPartySize, metaTableName, messagesQuery.data?.messages, older, sessionId]);

  const feed: GuestChatFeedMessage[] = useMemo(
    () => mergeGuestChatFeed(allServerMessages, outbox),
    [allServerMessages, outbox],
  );

  const hasMore = olderHasMore ?? messagesQuery.data?.hasMore ?? false;

  const patchOutbox = useCallback(
    (clientMsgId: string, patch: Partial<GuestChatLocalMessage>) => {
      setOutbox((prev) =>
        prev.map((item) =>
          item.clientMsgId === clientMsgId ? { ...item, ...patch } : item,
        ),
      );
    },
    [],
  );

  const removeOutboxItem = useCallback((clientMsgId: string) => {
    setOutbox((prev) => prev.filter((item) => item.clientMsgId !== clientMsgId));
  }, []);

  const markClosed = useCallback(
    (closedAt?: string | null) => {
      setClosedByError(true);
      if (!sessionId) return;
      queryClient.setQueryData<GuestChatMessagesPage | undefined>(
        guestChatKeys.messages(sessionId),
        (prev) => markGuestChatMessagesClosed(prev),
      );
      queryClient.setQueryData<GuestChatOverview | undefined>(
        guestChatKeys.overview(storeId ?? "none"),
        (prev) => markGuestChatThreadClosed(prev, sessionId, { closedAt }, channel),
      );
    },
    [channel, queryClient, sessionId, storeId],
  );

  const cacheServerMessage = useCallback(
    (saved: GuestChatMessage) => {
      if (!sessionId) return;
      const normalized = normalizeGuestChatMessage(saved, {
        sessionId,
        tableName: metaTableName,
        partySize: metaPartySize,
      });
      queryClient.setQueryData<GuestChatMessagesPage | undefined>(
        guestChatKeys.messages(sessionId),
        (prev) => {
          const base = prev ?? { messages: [], hasMore: false };
          return { ...base, messages: upsertGuestChatMessage(base.messages, normalized) };
        },
      );
      queryClient.setQueryData<GuestChatOverview | undefined>(
        guestChatKeys.overview(storeId ?? "none"),
        (prev) => applyOwnGuestChatReplyToOverview(prev, normalized, channel),
      );
    },
    [channel, metaPartySize, metaTableName, queryClient, sessionId, storeId],
  );

  const deliver = useCallback(
    async (
      local: GuestChatLocalMessage,
      image?: GuestChatImageInput,
    ): Promise<GuestChatSendResult> => {
      if (!sessionId || !user) {
        return { ok: false, error: "当前账号暂无回复权限" };
      }
      if (closed) {
        removeOutboxItem(local.clientMsgId);
        return { ok: false, closed: true, error: "本桌已结束，无法继续回复" };
      }
      try {
        let mediaId = local.uploadedMediaId ?? null;
        if (local.kind === "IMAGE") {
          if (!mediaId) {
            if (!image?.uri) throw new Error("图片已失效，请重新选择");
            patchOutbox(local.clientMsgId, { localStatus: "uploading", localError: null });
            const prepared = await prepareGuestChatImageFile(
              image.uri,
              image.width,
              image.height,
            );
            const uploaded = await (isInquiry
              ? guestChatApi.inquiryUploadMedia(sessionId, {
                  uri: prepared.uri,
                  name: prepared.fileName,
                  type: prepared.mimeType,
                })
              : guestChatApi.uploadMedia(sessionId, {
                  uri: prepared.uri,
                  name: prepared.fileName,
                  type: prepared.mimeType,
                }));
            mediaId = uploaded.mediaId;
            patchOutbox(local.clientMsgId, {
              uploadedMediaId: mediaId,
              localStatus: "sending",
              localError: null,
              media: local.media ? { ...local.media, id: mediaId } : { id: mediaId },
            });
          } else {
            patchOutbox(local.clientMsgId, { localStatus: "sending", localError: null });
          }
        } else {
          patchOutbox(local.clientMsgId, { localStatus: "sending", localError: null });
        }

        const input: SendGuestChatMessageInput = {
          sessionId,
          kind: local.kind,
          clientMsgId: local.clientMsgId,
          ...(local.kind === "TEXT"
            ? { content: local.content ?? "" }
            : { mediaId: mediaId as string }),
          ...(local.replyToMessageId ? { replyToMessageId: local.replyToMessageId } : {}),
        };
        const saved = await (isInquiry
          ? guestChatApi.inquirySend({ ...input, threadId: sessionId })
          : guestChatApi.send(input));
        removeOutboxItem(local.clientMsgId);
        cacheServerMessage(saved);
        setSendError(null);
        return { ok: true };
      } catch (error) {
        if (isTableSessionClosedError(error)) {
          removeOutboxItem(local.clientMsgId);
          markClosed();
          const closedMessage = isInquiry ? "本次门店咨询已结束，回复未发送" : "本桌已结束，回复未发送";
          setSendError(closedMessage);
          return { ok: false, closed: true, error: closedMessage };
        }
        const message = readableMessage(error);
        patchOutbox(local.clientMsgId, { localStatus: "failed", localError: message });
        setSendError(message);
        return { ok: false, error: message };
      }
    },
    [
      cacheServerMessage,
      closed,
      isInquiry,
      markClosed,
      patchOutbox,
      removeOutboxItem,
      sessionId,
      user,
    ],
  );

  const buildLocalMessage = useCallback(
    (input: {
      kind: "TEXT" | "IMAGE";
      content?: string | null;
      media?: GuestChatLocalMessage["media"];
      localImageUri?: string | null;
      replyTarget?: GuestChatMessage | null;
      localStatus: GuestChatLocalMessage["localStatus"];
    }): GuestChatLocalMessage | null => {
      if (!sessionId || !user) return null;
      const clientMsgId = newGuestChatClientMsgId("s");
      const replyTarget = input.replyTarget
        ? normalizeGuestChatMessage(input.replyTarget, {
            sessionId,
            tableName: metaTableName,
            partySize: metaPartySize,
          })
        : null;
      return {
        id: `pending-${clientMsgId}`,
        sessionId,
        tableName: metaTableName,
        partySize: metaPartySize,
        senderType: "STAFF",
        senderEmployeeId: user.id,
        senderName: user.name,
        senderRoles: [...(user.roles ?? [])],
        kind: input.kind,
        content: input.content ?? null,
        media: input.media ?? null,
        replyToMessageId: replyTarget?.id ?? null,
        replyTo: replyTarget ? buildGuestChatReplyPreview(replyTarget) : null,
        targetSessionId: sessionId,
        clientMsgId,
        createdAt: new Date().toISOString(),
        localStatus: input.localStatus,
        localError: null,
        uploadedMediaId: null,
        localImageUri: input.localImageUri ?? null,
      };
    },
    [metaPartySize, metaTableName, sessionId, user],
  );

  const sendText = useCallback(
    async (
      rawContent: string,
      replyTarget?: GuestChatMessage | null,
    ): Promise<GuestChatSendResult> => {
      const content = rawContent.trim();
      if (!content) return { ok: false, error: "请输入回复内容" };
      if (content.length > GUEST_CHAT_CONTENT_MAX) {
        return { ok: false, error: `回复最多 ${GUEST_CHAT_CONTENT_MAX} 字` };
      }
      if (closed) return { ok: false, closed: true, error: "本桌已结束，无法继续回复" };
      const local = buildLocalMessage({
        kind: "TEXT",
        content,
        replyTarget,
        localStatus: "sending",
      });
      if (!local) return { ok: false, error: "当前账号暂无回复权限" };
      setSendError(null);
      setOutbox((prev) => [...prev, local]);
      return deliver(local);
    },
    [buildLocalMessage, closed, deliver],
  );

  const sendImage = useCallback(
    async (
      image: GuestChatImageInput,
      replyTarget?: GuestChatMessage | null,
    ): Promise<GuestChatSendResult> => {
      if (closed) return { ok: false, closed: true, error: "本桌已结束，无法继续回复" };
      const local = buildLocalMessage({
        kind: "IMAGE",
        media: {
          id: "",
          width: image.width || null,
          height: image.height || null,
          thumbnailUrl: image.uri,
          url: image.uri,
        },
        localImageUri: image.uri,
        replyTarget,
        localStatus: "uploading",
      });
      if (!local) return { ok: false, error: "当前账号暂无回复权限" };
      setSendError(null);
      setOutbox((prev) => [...prev, local]);
      return deliver(local, image);
    },
    [buildLocalMessage, closed, deliver],
  );

  const retryLocal = useCallback(
    async (local: GuestChatLocalMessage): Promise<GuestChatSendResult> => {
      if (closed) return { ok: false, closed: true, error: "本桌已结束，无法继续回复" };
      const image =
        local.kind === "IMAGE"
          ? {
              uri: local.localImageUri ?? local.media?.url ?? local.media?.thumbnailUrl ?? "",
              width: local.media?.width ?? 0,
              height: local.media?.height ?? 0,
            }
          : undefined;
      if (local.kind === "IMAGE" && !image?.uri) {
        const message = "图片已失效，请重新选择";
        patchOutbox(local.clientMsgId, { localStatus: "failed", localError: message });
        setSendError(message);
        return { ok: false, error: message };
      }
      setSendError(null);
      patchOutbox(local.clientMsgId, {
        localStatus: local.kind === "IMAGE" && !local.uploadedMediaId ? "uploading" : "sending",
        localError: null,
      });
      return deliver(local, image);
    },
    [closed, deliver, patchOutbox],
  );

  const loadOlder = useCallback(async () => {
    if (!sessionId || loadingOlder || !hasMore) return;
    const oldest = allServerMessages[0];
    if (!oldest) return;
    if (typeof oldest.seq !== "number" || oldest.seq <= 0) {
      setOlderHasMore(false);
      return;
    }
    setLoadingOlder(true);
    try {
      const page = normalizeGuestChatMessagesPage(
        isInquiry
          ? await guestChatApi.inquiryMessages({
              threadId: sessionId,
              beforeSeq: oldest.seq,
              limit: GUEST_CHAT_PAGE_SIZE,
            })
          : await guestChatApi.messages({
              sessionId,
              beforeSeq: oldest.seq,
              limit: GUEST_CHAT_PAGE_SIZE,
            }),
      );
      setOlder((prev) => {
        const byId = new Map<string, GuestChatMessage>();
        for (const message of [...prev, ...page.messages]) byId.set(message.id, message);
        return sortGuestChatMessages([...byId.values()]);
      });
      setOlderHasMore(page.hasMore);
    } catch (error) {
      setSendError(readableMessage(error));
    } finally {
      setLoadingOlder(false);
    }
  }, [allServerMessages, hasMore, isInquiry, loadingOlder, sessionId]);

  const clearSendError = useCallback(() => setSendError(null), []);

  return {
    messagesQuery,
    feed,
    serverMessages: allServerMessages,
    hasMore,
    loadingOlder,
    loadOlder,
    outbox,
    closed,
    sendError,
    clearSendError,
    sendText,
    sendImage,
    retryLocal,
    removeOutboxItem,
  };
}