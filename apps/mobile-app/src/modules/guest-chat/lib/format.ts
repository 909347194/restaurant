import { ERROR_CODES, ROLE_LABELS, type RoleCode } from "@restaurant/shared";

import type {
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

const ROLE_PRIORITY: readonly RoleCode[] = [
  "STORE_MANAGER",
  "MANAGER",
  "HEAD_CHEF",
  "DEPUTY_HEAD_CHEF",
  "STAFF",
];

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/** 员工发送者姓名/角色快照 → 展示职称（取最高管理角色；未知角色原样降级） */
export function guestChatRoleLabel(roles: readonly string[] | null | undefined): string | null {
  if (!roles || roles.length === 0) return null;
  for (const code of ROLE_PRIORITY) {
    if (roles.includes(code)) return ROLE_LABELS[code] ?? code;
  }
  const first = roles.find((role) => role.trim());
  if (!first) return null;
  return ROLE_LABELS[first as RoleCode] ?? first;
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

export function guestChatSenderName(message: Pick<GuestChatMessage, "senderType" | "senderName">): string {
  if (message.senderType === "GUEST") return "本桌顾客";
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

/** 线程排序：待回复优先，再按最近消息时间倒序 */
export function compareGuestChatThreads(
  a: GuestChatThreadSummary,
  b: GuestChatThreadSummary,
): number {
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

export function summarizeGuestChatThreads(
  threads: readonly GuestChatThreadSummary[],
): GuestChatOverview {
  return {
    threads: sortGuestChatThreads(threads),
    totalUnread: threads.reduce((sum, thread) => sum + Math.max(0, thread.unreadCount), 0),
    waitingCount: threads.filter((thread) => thread.waitingForReply).length,
  };
}

function normalizeThread(raw: GuestChatThreadSummary): GuestChatThreadSummary {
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
  return {
    sessionId: asString(record.sessionId) ?? "",
    tableName: asString(record.tableName) ?? "本桌",
    partySize: asNumber(record.partySize) ?? 0,
    lastMessage,
    unreadCount: Math.max(0, Math.floor(asNumber(record.unreadCount) ?? 0)),
    waitingForReply: Boolean(record.waitingForReply),
    lastAt:
      asString(record.lastAt) ??
      lastMessage?.createdAt ??
      new Date(0).toISOString(),
  };
}

export function normalizeGuestChatOverview(raw: GuestChatOverview | null | undefined): GuestChatOverview {
  if (!raw) return { threads: [], totalUnread: 0, waitingCount: 0 };
  const threads = Array.isArray(raw.threads) ? raw.threads.map(normalizeThread) : [];
  return summarizeGuestChatThreads(threads);
}

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const GUEST_CHAT_RESET_HOUR = 2;

/**
 * 最近一次 Asia/Shanghai 02:00 清空时刻（毫秒），依据服务端时间计算，避免客户端时钟偏差。
 * 服务端清空后，早于该时刻的消息不应再出现在当前会话/本地 older 缓存里。
 */
export function guestChatResetBoundaryMs(serverTime?: string | null): number | null {
  const serverMs = serverTime ? Date.parse(serverTime) : Number.NaN;
  if (!Number.isFinite(serverMs)) return null;
  const shifted = new Date(serverMs + SHANGHAI_OFFSET_MS);
  let boundary =
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
      GUEST_CHAT_RESET_HOUR,
      0,
      0,
      0,
    ) - SHANGHAI_OFFSET_MS;
  if (boundary > serverMs) boundary -= DAY_MS;
  return boundary;
}

/** 过滤掉早于最近一次每日清空时刻的跨日旧消息（解析失败的保留，避免误删） */
export function filterGuestChatMessagesSinceReset<T extends { createdAt: string }>(
  messages: readonly T[],
  serverTime?: string | null,
): T[] {
  const boundary = guestChatResetBoundaryMs(serverTime);
  if (boundary === null) return [...messages];
  return messages.filter((message) => {
    const at = Date.parse(message.createdAt);
    return Number.isNaN(at) || at >= boundary;
  });
}

export function normalizeGuestChatMessagesPage(
  raw: GuestChatMessagesPage | null | undefined,
): GuestChatMessagesPage {
  if (!raw) return { messages: [], hasMore: false };
  return {
    ...raw,
    messages: sortGuestChatMessages(
      Array.isArray(raw.messages) ? raw.messages.map((message) => normalizeGuestChatMessage(message)) : [],
    ),
    hasMore: Boolean(raw.hasMore),
  };
}

/**
 * 把一条实时/HTTPS 消息合并进 overview 缓存：
 * - 线程不存在时新建（需消息带 tableName/partySize）；
 * - 仅顾客消息 +1 未读并置待回复；员工回复（自己或其他同事）不增未读；
 * - 最后一条消息始终按最新 createdAt 更新，最终重算 totalUnread / waitingCount。
 */
export function applyGuestChatMessageToOverview(
  prev: GuestChatOverview | undefined,
  rawMessage: GuestChatMessage,
): GuestChatOverview | undefined {
  if (!prev) return prev;
  const message = normalizeGuestChatMessage(rawMessage);
  if (!message.sessionId) return prev;
  const existing = prev.threads.find((thread) => thread.sessionId === message.sessionId);
  const isGuest = message.senderType === "GUEST";
  const unreadIncrement = isGuest ? 1 : 0;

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
        tableName: message.tableName ?? existing.tableName,
        partySize: message.partySize ?? existing.partySize,
        lastMessage: isNewer ? guestChatLastMessageOf(message) : existing.lastMessage,
        lastAt: isNewer ? message.createdAt : existing.lastAt,
        waitingForReply: isNewer ? isGuest : existing.waitingForReply,
        unreadCount: existing.unreadCount + unreadIncrement,
      }
    : {
        sessionId: message.sessionId,
        tableName: message.tableName ?? "本桌",
        partySize: message.partySize ?? 0,
        lastMessage: guestChatLastMessageOf(message),
        unreadCount: unreadIncrement,
        waitingForReply: isGuest,
        lastAt: message.createdAt,
      };

  return summarizeGuestChatThreads([
    ...prev.threads.filter((thread) => thread.sessionId !== message.sessionId),
    updated,
  ]);
}

/** 员工自己回复成功后同步 overview 摘要（不增未读，清待回复） */
export function applyOwnGuestChatReplyToOverview(
  prev: GuestChatOverview | undefined,
  rawMessage: GuestChatMessage,
): GuestChatOverview | undefined {
  if (!prev) return prev;
  const message = normalizeGuestChatMessage(rawMessage);
  if (!message.sessionId) return prev;
  const existing = prev.threads.find((thread) => thread.sessionId === message.sessionId);
  if (!existing) {
    return summarizeGuestChatThreads([
      ...prev.threads,
      {
        sessionId: message.sessionId,
        tableName: message.tableName ?? "本桌",
        partySize: message.partySize ?? 0,
        lastMessage: guestChatLastMessageOf(message),
        unreadCount: 0,
        waitingForReply: false,
        lastAt: message.createdAt,
      },
    ]);
  }
  return summarizeGuestChatThreads([
    ...prev.threads.filter((thread) => thread.sessionId !== message.sessionId),
    {
      ...existing,
      tableName: message.tableName ?? existing.tableName,
      partySize: message.partySize ?? existing.partySize,
      lastMessage: guestChatLastMessageOf(message),
      lastAt: message.createdAt,
      waitingForReply: false,
    },
  ]);
}

/** 进入单桌对话页标记已读后：该线程未读清零，重算总未读与待回复 */
export function applyGuestChatReadToOverview(
  prev: GuestChatOverview | undefined,
  sessionId: string,
): GuestChatOverview | undefined {
  if (!prev) return prev;
  let changed = false;
  const threads = prev.threads.map((thread) => {
    if (thread.sessionId !== sessionId || thread.unreadCount === 0) return thread;
    changed = true;
    return { ...thread, unreadCount: 0 };
  });
  if (!changed) return prev;
  return summarizeGuestChatThreads(threads);
}

export function removeGuestChatThreadFromOverview(
  prev: GuestChatOverview | undefined,
  sessionId: string,
): GuestChatOverview | undefined {
  if (!prev) return prev;
  const threads = prev.threads.filter((thread) => thread.sessionId !== sessionId);
  if (threads.length === prev.threads.length) return prev;
  return summarizeGuestChatThreads(threads);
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