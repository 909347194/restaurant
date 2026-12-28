import { ERROR_CODES } from "@restaurant/shared";

import type {
  GuestChatChannel,
  GuestChatKind,
  GuestChatLocalMessage,
  GuestChatMedia,
  GuestChatMessage,
  GuestChatMessagesPage,
  GuestChatOverview,
  GuestChatReplyPreview,
  GuestChatSenderType,
  GuestChatThreadLastMessage,
  GuestChatThreadSummary,
} from "../types";

/**
 * 顾客接待纯函数（不依赖 React Native / Expo，便于单测）：
 * 归一化、消息去重/排序、overview 增量维护、角色标签、clientMsgId、关闭错误识别。
 */

export type GuestChatFeedMessage = GuestChatMessage &
  Partial<
    Pick<GuestChatLocalMessage, "localStatus" | "localError" | "uploadedMediaId" | "localImageUri">
  >;

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/** 生成幂等 clientMsgId（员工回复用 s: 前缀，与顾客 c: 前缀区分；长度 ≤64） */
export function newGuestChatClientMsgId(prefix: "s" | "c" = "s"): string {
  const rand = () => Math.random().toString(36).slice(2, 10);
  return `${prefix}:${Date.now().toString(36)}-${rand()}${rand()}`;
}

function normalizeMedia(raw: unknown, message?: Partial<GuestChatMessage>): GuestChatMedia | null {
  const record = asRecord(raw);
  if (record) {
    const id = asString(record.id) ?? asString(record.mediaId) ?? "";
    const url = asString(record.url) ?? asString(record.imageUrl);
    const thumbnailUrl = asString(record.thumbnailUrl) ?? asString(record.thumbUrl);
    if (id || url || thumbnailUrl) {
      return {
        id,
        mime: asString(record.mime) ?? asString(record.mimeType),
        width: asNumber(record.width),
        height: asNumber(record.height),
        thumbnailUrl,
        url,
      };
    }
  }
  // 兼容后端只返回平铺 mediaId/imageUrl 的情况
  if (message?.mediaId || message?.imageUrl) {
    return {
      id: message.mediaId ?? "",
      width: asNumber(message.imageWidth),
      height: asNumber(message.imageHeight),
      thumbnailUrl: asString(message.imageUrl),
      url: asString(message.imageUrl),
    };
  }
  return null;
}

function normalizeReplyPreview(raw: unknown): GuestChatReplyPreview | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id) ?? asString(record.messageId) ?? "";
  if (!id) return null;
  const senderType = parseSenderType(record.senderType);
  const kind: GuestChatKind = record.kind === "IMAGE" ? "IMAGE" : "TEXT";
  // 共享 schema 的引用预览只带 mediaId（不含 URL）；补成最小 media，供卡片走鉴权媒体接口加载缩略图
  const mediaId = asString(record.mediaId);
  const rawMedia = record.media ?? record.image ?? (mediaId ? { id: mediaId } : null);
  return {
    id,
    senderType,
    senderName: asString(record.senderName),
    kind,
    content: typeof record.content === "string" ? record.content : null,
    media: normalizeMedia(rawMedia),
  };
}

function parseSenderType(value: unknown): GuestChatSenderType {
  if (value === "GUEST" || value === "STAFF" || value === "SYSTEM") return value;
  return "STAFF";
}

/** 归一化单条消息，补齐旧缓存/后端缺省字段（防御热更新旧缓存与可选字段缺失） */
export function normalizeGuestChatMessage(
  raw: GuestChatMessage,
  fallback?: { sessionId?: string; tableName?: string | null; partySize?: number | null },
): GuestChatMessage {
  const record = raw as unknown as Record<string, unknown>;
  const senderType = parseSenderType(record.senderType);
  const kind: GuestChatKind = record.kind === "IMAGE" ? "IMAGE" : "TEXT";
  const media = normalizeMedia(record.media ?? record.image ?? null, raw);
  const replyTo = normalizeReplyPreview(record.replyTo ?? record.reply ?? null);
  return {
    id: asString(record.id) ?? "",
    sessionId: asString(record.sessionId) ?? fallback?.sessionId ?? "",
    tableName: asString(record.tableName) ?? fallback?.tableName ?? null,
    partySize: asNumber(record.partySize) ?? fallback?.partySize ?? null,
    senderType,
    senderEmployeeId:
      asString(record.senderEmployeeId) ?? asString(record.senderEmployeeID) ?? null,
    senderName: asString(record.senderName),
    senderStoreName: asString(record.senderStoreName),
    senderRoles: Array.isArray(record.senderRoles)
      ? record.senderRoles.filter((role): role is string => typeof role === "string")
      : [],
    kind,
    content: typeof record.content === "string" ? record.content : null,
    media,
    replyToMessageId: asString(record.replyToMessageId) ?? asString(record.replyTo) ?? null,
    replyTo,
    targetSessionId: asString(record.targetSessionId),
    clientMsgId: asString(record.clientMsgId) ?? "",
    createdAt: asString(record.createdAt) ?? new Date(0).toISOString(),
    mediaId: asString(record.mediaId) ?? media?.id ?? null,
    imageUrl: asString(record.imageUrl) ?? media?.url ?? media?.thumbnailUrl ?? null,
    imageWidth: asNumber(record.imageWidth) ?? media?.width ?? null,
    imageHeight: asNumber(record.imageHeight) ?? media?.height ?? null,
  };
}

export function guestChatMessagePreview(message: {
  kind: GuestChatKind;
  content?: string | null;
  media?: GuestChatMedia | null;
}): string {
  if (message.kind === "IMAGE") {
    const text = message.content?.trim();
    return text || "[图片]";
  }
  return message.content?.trim() ?? "";
}

export function guestChatLastMessageOf(message: GuestChatMessage): GuestChatThreadLastMessage {
  return {
    kind: message.kind,
    preview: guestChatMessagePreview(message),
    senderType: message.senderType,
    createdAt: message.createdAt,
  };
}

export function guestChatSenderName(
  message: Pick<GuestChatMessage, "senderType" | "senderName">,
  channel: GuestChatChannel = "TABLE",
): string {
  if (message.senderType === "GUEST") return channel === "INQUIRY" ? "顾客" : "本桌顾客";
  if (message.senderType === "SYSTEM") return "系统";
  return message.senderName?.trim() || "同事";
}

export function buildGuestChatReplyPreview(message: GuestChatMessage): GuestChatReplyPreview {
  return {
    id: message.id,
    senderType: message.senderType,
    senderName: message.senderName ?? null,
    kind: message.kind,
    content: message.content ?? null,
    media: message.media ?? null,
  };
}

/** 消息排序：createdAt 正序，同毫秒按 id 兜底，避免顺序抖动 */
export function sortGuestChatMessages<T extends GuestChatMessage>(messages: readonly T[]): T[] {
  return [...messages].sort((a, b) => {
    const at = Date.parse(a.createdAt);
    const bt = Date.parse(b.createdAt);
    const av = Number.isNaN(at) ? 0 : at;
    const bv = Number.isNaN(bt) ? 0 : bt;
    if (av !== bv) return av - bv;
    return a.id.localeCompare(b.id);
  });
}

/** 幂等 upsert：同 id 或同 clientMsgId 视为同一条（HTTP 返回 + Socket 广播去重） */
export function upsertGuestChatMessage<T extends GuestChatMessage>(
  list: readonly T[],
  incoming: GuestChatMessage,
): T[] {
  const normalized = normalizeGuestChatMessage(incoming) as T;
  const index = list.findIndex(
    (item) => item.id === normalized.id || (normalized.clientMsgId && item.clientMsgId === normalized.clientMsgId),
  );
  if (index < 0) return sortGuestChatMessages([...list, normalized]);
  const next = [...list];
  next[index] = { ...list[index], ...normalized } as T;
  return sortGuestChatMessages(next);
}

/** 合并服务端消息与本地乐观消息：服务端已存在同 id/clientMsgId 时以服务端为准 */
export function mergeGuestChatFeed(
  serverMessages: readonly GuestChatMessage[],
  localMessages: readonly GuestChatLocalMessage[],
): GuestChatFeedMessage[] {
  const seenIds = new Set(serverMessages.map((message) => message.id));
  const seenClientMsgIds = new Set(
    serverMessages.map((message) => message.clientMsgId).filter(Boolean),
  );
  const pending = localMessages.filter(
    (message) => !seenIds.has(message.id) && !seenClientMsgIds.has(message.clientMsgId),
  );
  return sortGuestChatMessages<GuestChatFeedMessage>([
    ...serverMessages.map((message) => normalizeGuestChatMessage(message) as GuestChatFeedMessage),
    ...pending,
  ]);
}

/** 线程排序：接待中在前（待回复优先，再按最近消息时间倒序）；已结束在后按关闭时间倒序 */
export function compareGuestChatThreads(
  a: GuestChatThreadSummary,
  b: GuestChatThreadSummary,
): number {
  const aClosed = a.state === "CLOSED";
  const bClosed = b.state === "CLOSED";
  if (aClosed !== bClosed) return aClosed ? 1 : -1;
  if (aClosed && bClosed) {
    const ac = Date.parse(a.closedAt ?? a.lastAt);
    const bc = Date.parse(b.closedAt ?? b.lastAt);
    const av = Number.isNaN(ac) ? 0 : ac;
    const bv = Number.isNaN(bc) ? 0 : bc;
    if (av !== bv) return bv - av;
    return a.sessionId.localeCompare(b.sessionId);
  }
  if (a.waitingForReply !== b.waitingForReply) return a.waitingForReply ? -1 : 1;
  const at = Date.parse(a.lastAt);
  const bt = Date.parse(b.lastAt);
  const av = Number.isNaN(at) ? 0 : at;
  const bv = Number.isNaN(bt) ? 0 : bt;
  if (av !== bv) return bv - av;
  return a.sessionId.localeCompare(b.sessionId);
}

export function sortGuestChatThreads(
  threads: readonly GuestChatThreadSummary[],
): GuestChatThreadSummary[] {
  return [...threads].sort(compareGuestChatThreads);
}

/** 汇总 overview：未读与待回复只统计接待中线程（已结束不计角标） */
export function summarizeGuestChatThreads(
  threads: readonly GuestChatThreadSummary[],
  meta?: { dayKey?: string; resetEpoch?: number },
): GuestChatOverview {
  const sorted = sortGuestChatThreads(threads);
  const active = sorted.filter((thread) => thread.state !== "CLOSED");
  return {
    threads: sorted,
    totalUnread: active.reduce((sum, thread) => sum + Math.max(0, thread.unreadCount), 0),
    waitingCount: active.filter((thread) => thread.waitingForReply).length,
    ...(meta?.dayKey !== undefined ? { dayKey: meta.dayKey } : {}),
    ...(meta?.resetEpoch !== undefined ? { resetEpoch: meta.resetEpoch } : {}),
  };
}

/** 拆分接待中 / 已结束两列（门店页分段筛选使用） */
export function splitGuestChatThreads(
  overview: GuestChatOverview | undefined,
  channel: GuestChatChannel = "TABLE",
): {
  active: GuestChatThreadSummary[];
  closed: GuestChatThreadSummary[];
} {
  const threads = (channel === "INQUIRY" ? overview?.inquiryThreads : overview?.threads) ?? [];
  return {
    active: threads.filter((thread) => thread.state !== "CLOSED"),
    closed: threads.filter((thread) => thread.state === "CLOSED"),
  };
}

function summarizeInquiry(
  threads: readonly GuestChatThreadSummary[],
  prev: GuestChatOverview,
): GuestChatOverview {
  const sorted = sortGuestChatThreads(threads);
  const active = sorted.filter((thread) => thread.state !== "CLOSED");
  return {
    ...prev,
    inquiryThreads: sorted,
    inquiryUnread: active.reduce((sum, thread) => sum + Math.max(0, thread.unreadCount), 0),
    inquiryWaitingCount: active.filter((thread) => thread.waitingForReply).length,
  };
}

function listOfChannel(
  overview: GuestChatOverview,
  channel: GuestChatChannel,
): GuestChatThreadSummary[] {
  return channel === "INQUIRY" ? (overview.inquiryThreads ?? []) : overview.threads;
}

function normalizeThread(
  raw: GuestChatThreadSummary,
  channel: GuestChatChannel = "TABLE",
): GuestChatThreadSummary {
  const record = raw as unknown as Record<string, unknown>;
  const lastRaw = asRecord(record.lastMessage);
  const lastMessage: GuestChatThreadLastMessage | null = lastRaw
    ? {
        kind: lastRaw.kind === "IMAGE" ? "IMAGE" : "TEXT",
        preview: typeof lastRaw.preview === "string" ? lastRaw.preview : "",
        senderType: parseSenderType(lastRaw.senderType),
        createdAt: asString(lastRaw.createdAt) ?? "",
      }
    : null;
  const state = record.state === "CLOSED" ? "CLOSED" : "ACTIVE";
  const closedAt = state === "CLOSED" ? (asString(record.closedAt) ?? null) : null;
  return {
    sessionId:
      asString(record.sessionId) ??
      asString(record.threadId) ??
      "",
    channel,
    tableName:
      asString(record.tableName) ??
      asString(record.guestLabel) ??
      (channel === "INQUIRY" ? "门店访客" : "本桌"),
    partySize: asNumber(record.partySize) ?? 0,
    state,
    closedAt,
    lastMessage,
    // 已结束只读会话不保留未读/待回复，避免角标与标签误导
    unreadCount:
      state === "CLOSED" ? 0 : Math.max(0, Math.floor(asNumber(record.unreadCount) ?? 0)),
    waitingForReply: state === "CLOSED" ? false : Boolean(record.waitingForReply),
    lastAt:
      asString(record.lastAt) ?? closedAt ?? lastMessage?.createdAt ?? new Date(0).toISOString(),
  };
}

export function normalizeGuestChatOverview(raw: GuestChatOverview | null | undefined): GuestChatOverview {
  if (!raw) {
    return { threads: [], totalUnread: 0, waitingCount: 0, inquiryThreads: [], inquiryUnread: 0, inquiryWaitingCount: 0 };
  }
  const record = raw as unknown as Record<string, unknown>;
  const threads = Array.isArray(raw.threads)
    ? raw.threads.map((thread) => normalizeThread(thread, "TABLE"))
    : [];
  const inquiryThreads = Array.isArray(raw.inquiryThreads)
    ? raw.inquiryThreads.map((thread) => normalizeThread(thread, "INQUIRY"))
    : [];
  const dayKey = asString(record.dayKey);
  const resetEpoch = asNumber(record.resetEpoch);
  const base = summarizeGuestChatThreads(threads, {
    ...(dayKey ? { dayKey } : {}),
    ...(resetEpoch !== null ? { resetEpoch } : {}),
  });
  return summarizeInquiry(inquiryThreads, base);
}

export function normalizeGuestChatMessagesPage(
  raw: GuestChatMessagesPage | null | undefined,
): GuestChatMessagesPage {
  if (!raw) return { messages: [], hasMore: false };
  const record = raw as unknown as Record<string, unknown>;
  return {
    ...raw,
    messages: sortGuestChatMessages(
      Array.isArray(raw.messages) ? raw.messages.map((message) => normalizeGuestChatMessage(message)) : [],
    ),
    hasMore: Boolean(raw.hasMore),
    closed: Boolean(raw.closed),
    dayKey: asString(record.dayKey),
    resetEpoch: asNumber(record.resetEpoch),
  };
}

/** 判断两页业务日/清空纪元是否不同（不同即需要丢弃本地翻页缓存） */
export function isGuestChatTimelineStale(
  prev: { dayKey?: string | null; resetEpoch?: number | null } | null | undefined,
  next: { dayKey?: string | null; resetEpoch?: number | null } | null | undefined,
): boolean {
  if (!prev || !next) return false;
  if (
    typeof prev.resetEpoch === "number" &&
    typeof next.resetEpoch === "number" &&
    prev.resetEpoch !== next.resetEpoch
  ) {
    return true;
  }
  if (prev.dayKey && next.dayKey && prev.dayKey !== next.dayKey) return true;
  return false;
}

/**
 * 把一条实时/HTTPS 消息合并进 overview 缓存：
 * - 线程不存在时新建（需消息带 tableName/partySize）；已结束线程不因迟到消息重开未读；
 * - 仅接待中的顾客消息 +1 未读并置待回复；员工回复（自己或其他同事）不增未读；
 * - 最后一条消息始终按最新 createdAt 更新，最终重算 totalUnread / waitingCount（只算接待中）。
 */
export function applyGuestChatMessageToOverview(
  prev: GuestChatOverview | undefined,
  rawMessage: GuestChatMessage,
  channel: GuestChatChannel = "TABLE",
): GuestChatOverview | undefined {
  if (!prev) return prev;
  const message = normalizeGuestChatMessage(rawMessage);
  if (!message.sessionId) return prev;
  const threads = listOfChannel(prev, channel);
  const existing = threads.find((thread) => thread.sessionId === message.sessionId);
  const isGuest = message.senderType === "GUEST";
  const existingClosed = existing?.state === "CLOSED";
  const unreadIncrement = isGuest && !existingClosed ? 1 : 0;

  const incomingTime = Date.parse(message.createdAt);
  const existingTime = existing ? Date.parse(existing.lastAt) : Number.NaN;
  const isNewer =
    !existing ||
    Number.isNaN(existingTime) ||
    Number.isNaN(incomingTime) ||
    incomingTime >= existingTime;

  const updated: GuestChatThreadSummary = existing
    ? {
        ...existing,
        channel,
        tableName: message.tableName ?? existing.tableName,
        partySize: message.partySize ?? existing.partySize,
        lastMessage: isNewer ? guestChatLastMessageOf(message) : existing.lastMessage,
        lastAt: isNewer ? message.createdAt : existing.lastAt,
        waitingForReply: existingClosed
          ? false
          : isNewer
            ? isGuest
            : existing.waitingForReply,
        unreadCount: existing.unreadCount + unreadIncrement,
      }
    : {
        sessionId: message.sessionId,
        channel,
        tableName: message.tableName ?? (channel === "INQUIRY" ? "门店访客" : "本桌"),
        partySize: message.partySize ?? 0,
        state: "ACTIVE",
        closedAt: null,
        lastMessage: guestChatLastMessageOf(message),
        unreadCount: unreadIncrement,
        waitingForReply: isGuest,
        lastAt: message.createdAt,
      };

  const nextList = [...threads.filter((thread) => thread.sessionId !== message.sessionId), updated];
  if (channel === "INQUIRY") return summarizeInquiry(nextList, prev);
  return {
    ...prev,
    ...summarizeGuestChatThreads(nextList, { dayKey: prev.dayKey, resetEpoch: prev.resetEpoch }),
  };
}

/** 员工自己回复成功后同步 overview 摘要（不增未读，清待回复） */
export function applyOwnGuestChatReplyToOverview(
  prev: GuestChatOverview | undefined,
  rawMessage: GuestChatMessage,
  channel: GuestChatChannel = "TABLE",
): GuestChatOverview | undefined {
  if (!prev) return prev;
  const message = normalizeGuestChatMessage(rawMessage);
  if (!message.sessionId) return prev;
  const threads = listOfChannel(prev, channel);
  const existing = threads.find((thread) => thread.sessionId === message.sessionId);
  const fallbackName = channel === "INQUIRY" ? "门店访客" : "本桌";
  const nextList = existing
    ? [
        ...threads.filter((thread) => thread.sessionId !== message.sessionId),
        {
          ...existing,
          channel,
          tableName: message.tableName ?? existing.tableName,
          partySize: message.partySize ?? existing.partySize,
          lastMessage: guestChatLastMessageOf(message),
          lastAt: message.createdAt,
          waitingForReply: false,
        },
      ]
    : [
        ...threads,
        {
          sessionId: message.sessionId,
          channel,
          tableName: message.tableName ?? fallbackName,
          partySize: message.partySize ?? 0,
          state: "ACTIVE" as const,
          closedAt: null,
          lastMessage: guestChatLastMessageOf(message),
          unreadCount: 0,
          waitingForReply: false,
          lastAt: message.createdAt,
        },
      ];
  if (channel === "INQUIRY") return summarizeInquiry(nextList, prev);
  return {
    ...prev,
    ...summarizeGuestChatThreads(nextList, { dayKey: prev.dayKey, resetEpoch: prev.resetEpoch }),
  };
}

/** 进入单桌对话页标记已读后：该线程未读清零，重算总未读与待回复 */
export function applyGuestChatReadToOverview(
  prev: GuestChatOverview | undefined,
  sessionId: string,
  channel: GuestChatChannel = "TABLE",
): GuestChatOverview | undefined {
  if (!prev) return prev;
  let changed = false;
  const threads = listOfChannel(prev, channel).map((thread) => {
    if (thread.sessionId !== sessionId || thread.unreadCount === 0) return thread;
    changed = true;
    return { ...thread, unreadCount: 0 };
  });
  if (!changed) return prev;
  if (channel === "INQUIRY") return summarizeInquiry(threads, prev);
  return {
    ...prev,
    ...summarizeGuestChatThreads(threads, { dayKey: prev.dayKey, resetEpoch: prev.resetEpoch }),
  };
}

/** 会话关闭：线程保留在「已结束」列，只读；未读/待回复清零并从角标移除 */
export function markGuestChatThreadClosed(
  prev: GuestChatOverview | undefined,
  sessionId: string,
  info?: { closedAt?: string | null },
  channel: GuestChatChannel = "TABLE",
): GuestChatOverview | undefined {
  if (!prev) return prev;
  const threads = listOfChannel(prev, channel);
  const existing = threads.find((thread) => thread.sessionId === sessionId);
  if (!existing) return prev;
  const closedAt = info?.closedAt ?? existing.closedAt ?? new Date().toISOString();
  const nextList = threads.map((thread) =>
    thread.sessionId === sessionId
      ? {
          ...thread,
          state: "CLOSED" as const,
          closedAt,
          unreadCount: 0,
          waitingForReply: false,
        }
      : thread,
  );
  if (channel === "INQUIRY") return summarizeInquiry(nextList, prev);
  return {
    ...prev,
    ...summarizeGuestChatThreads(nextList, { dayKey: prev.dayKey, resetEpoch: prev.resetEpoch }),
  };
}

export function markGuestChatMessagesClosed(
  prev: GuestChatMessagesPage | undefined,
): GuestChatMessagesPage | undefined {
  if (!prev || prev.closed) return prev;
  return { ...prev, closed: true };
}
/** 会话关闭错误识别：HTTP 409 / 业务码 GUEST_CHAT_SESSION_CLOSED / TABLE_SESSION_CLOSED */
export function isTableSessionClosedError(error: unknown): boolean {
  const candidate = error as {
    status?: number;
    message?: string;
    code?: number | string;
    response?: { status?: number; data?: { message?: string; code?: number | string } };
  } | null;
  const status = candidate?.status ?? candidate?.response?.status;
  const code = candidate?.code ?? candidate?.response?.data?.code;
  const message = [candidate?.message, candidate?.response?.data?.message]
    .filter((part): part is string => typeof part === "string")
    .join(" ");
  if (code === ERROR_CODES.GUEST_CHAT_SESSION_CLOSED || code === "GUEST_CHAT_SESSION_CLOSED") {
    return true;
  }
  if (/TABLE_SESSION_CLOSED|GUEST_CHAT_SESSION_CLOSED/i.test(message)) return true;
  if (status === 409) return true;
  return false;
}

/** 线程最后一条摘要的展示文案（图片无文字时固定 [图片]） */
export function guestChatThreadPreview(
  lastMessage: GuestChatThreadLastMessage | null | undefined,
): string {
  if (!lastMessage) return "暂无消息";
  if (lastMessage.kind === "IMAGE") return lastMessage.preview.trim() || "[图片]";
  return lastMessage.preview.trim() || "暂无消息";
}

export function guestChatThreadSenderPrefix(senderType: GuestChatSenderType): string {
  if (senderType === "GUEST") return "顾客：";
  if (senderType === "STAFF") return "已回复：";
  return "";
}

/** 桌号展示：后端给 "A08" 时补「桌」，已带「桌」不重复 */
export function guestChatTableLabel(tableName: string | null | undefined): string {
  const name = tableName?.trim();
  if (!name) return "本桌";
  return /桌$/.test(name) ? name : `${name}桌`;
}

export function guestChatTableViewTitle(
  tableName: string | null | undefined,
  partySize: number | null | undefined,
): string {
  const label = guestChatTableLabel(tableName);
  return partySize && partySize > 0 ? `${label} · ${partySize}人` : label;
}

export function guestChatThreadUnreadBadge(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  const n = Math.floor(count);
  if (n <= 0) return null;
  return n > 99 ? "99+" : String(n);
}
