/**
 * 顾客桌台聊天（员工端）DTO 类型。
 *
 * 对应 docs/design/2026-12-22-顾客扫码聊天与门店接待设计.md 的 `/chat/guest/*` 契约。
 * 通用常量（字数/图片体积/分页上限）与 Socket 事件名复用 `@restaurant/shared`；
 * 员工端视图字段（含 sessionId / 桌号 / 引用预览扩展）暂由 APP 收口，组件不直接散落字段。
 */
import {
  GUEST_CHAT_CONTENT_MAX as SHARED_GUEST_CHAT_CONTENT_MAX,
  GUEST_CHAT_IMAGE_MAX_BYTES as SHARED_GUEST_CHAT_IMAGE_MAX_BYTES,
  GUEST_CHAT_KINDS,
  GUEST_CHAT_PAGE_SIZE_MAX,
  GUEST_CHAT_SENDER_TYPES,
  SOCKET_EVENTS,
} from "@restaurant/shared";

export const GUEST_CHAT_CONTENT_MAX = SHARED_GUEST_CHAT_CONTENT_MAX;
export const GUEST_CHAT_IMAGE_MAX_BYTES = SHARED_GUEST_CHAT_IMAGE_MAX_BYTES;
export const GUEST_CHAT_PAGE_SIZE = GUEST_CHAT_PAGE_SIZE_MAX;

/** 员工端 Socket 事件名（复用共享契约，避免与后端/顾客端漂移） */
export const GUEST_CHAT_SOCKET_EVENTS = {
  MESSAGE: SOCKET_EVENTS.STORE_GUEST_CHAT_MESSAGE,
  CLOSED: SOCKET_EVENTS.STORE_GUEST_CHAT_CLOSED,
} as const;

export type GuestChatSenderType = (typeof GUEST_CHAT_SENDER_TYPES)[number];
export type GuestChatKind = (typeof GUEST_CHAT_KINDS)[number];

export interface GuestChatMedia {
  id: string;
  mime?: string | null;
  width?: number | null;
  height?: number | null;
  /** 缩略/展示图地址（相对 API 根或带签名的短时地址） */
  thumbnailUrl?: string | null;
  /** 原图/大图地址（存在则点开大图优先使用） */
  url?: string | null;
}

export interface GuestChatReplyPreview {
  id: string;
  senderType: GuestChatSenderType;
  senderName?: string | null;
  kind: GuestChatKind;
  content?: string | null;
  media?: GuestChatMedia | null;
}

export interface GuestChatMessage {
  id: string;
  sessionId: string;
  tableName?: string | null;
  partySize?: number | null;
  senderType: GuestChatSenderType;
  /** 可选：若有则可区分本人/其他员工回复，用于本地未读增量估算 */
  senderEmployeeId?: string | null;
  senderName: string | null;
  senderRoles: string[];
  kind: GuestChatKind;
  content: string | null;
  media: GuestChatMedia | null;
  replyToMessageId: string | null;
  replyTo: GuestChatReplyPreview | null;
  /** 员工消息始终等于所在线程 sessionId，明确「仅该桌可见」 */
  targetSessionId?: string | null;
  clientMsgId: string;
  createdAt: string;
  /** 兼容字段：若后端只给 mediaId / imageUrl 时归一化会补齐 media */
  mediaId?: string | null;
  imageUrl?: string | null;
  imageWidth?: number | null;
  imageHeight?: number | null;
}

/** 客户端本地乐观/失败消息（只在当前页面 outbox 中存在，不写服务端缓存） */
export interface GuestChatLocalMessage extends GuestChatMessage {
  localStatus: "uploading" | "sending" | "failed";
  localError?: string | null;
  /** 本轮上传已拿到的 mediaId（重试发送时复用，避免重复上传） */
  uploadedMediaId?: string | null;
  localImageUri?: string | null;
}

export interface GuestChatThreadLastMessage {
  kind: GuestChatKind;
  preview: string;
  senderType: GuestChatSenderType;
  createdAt: string;
}

export interface GuestChatThreadSummary {
  sessionId: string;
  tableName: string;
  partySize: number;
  lastMessage: GuestChatThreadLastMessage | null;
  unreadCount: number;
  waitingForReply: boolean;
  lastAt: string;
}

export interface GuestChatOverview {
  threads: GuestChatThreadSummary[];
  totalUnread: number;
  waitingCount: number;
}

export interface GuestChatMessagesPage {
  messages: GuestChatMessage[];
  hasMore: boolean;
  /** 服务端时间（员工端返回）：用于识别最近一次每日 02:00 清空边界，丢弃跨日旧缓存 */
  serverTime?: string | null;
  /** 客户端扩展：收到关闭事件 / 发送返回已关闭时标记，仅存在于当前 App 缓存 */
  closed?: boolean;
}

export interface SendGuestChatMessageInput {
  sessionId: string;
  kind: GuestChatKind;
  content?: string;
  mediaId?: string;
  replyToMessageId?: string;
  clientMsgId: string;
}

export interface GuestChatUploadResult {
  mediaId: string;
  width?: number | null;
  height?: number | null;
  thumbnailUrl?: string | null;
  url?: string | null;
}

export interface GuestChatReadResult {
  /** 常见返回：该线程最新未读数（通常 0） */
  unreadCount?: number;
  totalUnread?: number;
  waitingCount?: number;
  /** 部分实现直接回 overview 摘要 */
  overview?: GuestChatOverview;
  threads?: GuestChatThreadSummary[];
}

export interface GuestChatMessageEventPayload {
  storeId: string;
  sessionId: string;
  message: GuestChatMessage;
}

export interface GuestChatClosedEventPayload {
  storeId: string;
  sessionId: string;
  closedAt?: string;
  status?: string;
}