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
  /** 04:00 sweep 清理已结束会话后服务端广播：客户端清空 guest-chat 缓存并重拉 */
  RESET: SOCKET_EVENTS.STORE_GUEST_CHAT_RESET,
  /** 门店咨询（scope=STORE 的独立售前聊天）新消息 */
  INQUIRY_MESSAGE: SOCKET_EVENTS.STORE_INQUIRY_CHAT_MESSAGE,
} as const;

export type GuestChatChannel = "TABLE" | "INQUIRY";

export type GuestChatThreadState = "ACTIVE" | "CLOSED";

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
  /** 员工所属门店名称快照（顾客/员工界面展示门店名，不展示内部职务）；顾客/系统消息为 null */
  senderStoreName?: string | null;
  senderRoles: string[];
  kind: GuestChatKind;
  content: string | null;
  media: GuestChatMedia | null;
  replyToMessageId: string | null;
  replyTo: GuestChatReplyPreview | null;
  /** 员工消息始终等于所在线程 sessionId，明确「仅该桌可见」 */
  targetSessionId?: string | null;
  clientMsgId: string;
  /** 会话内单调序号（分页游标 beforeSeq） */
  seq?: number | null;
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
  /** TABLE=在店桌台会话；INQUIRY=顾客扫码前「联系门店」独立咨询 */
  channel?: GuestChatChannel;
  tableName: string;
  partySize: number;
  /** ACTIVE=接待中（OPEN/SETTLED）；CLOSED=已结束（当天未清理，只读） */
  state: GuestChatThreadState;
  closedAt: string | null;
  lastMessage: GuestChatThreadLastMessage | null;
  unreadCount: number;
  waitingForReply: boolean;
  lastAt: string;
}

export interface GuestChatOverview {
  threads: GuestChatThreadSummary[];
  totalUnread: number;
  waitingCount: number;
  /** 门店咨询线程（与在店桌聊分开；每店独立、30 天滑动保留） */
  inquiryThreads?: GuestChatThreadSummary[];
  inquiryUnread?: number;
  inquiryWaitingCount?: number;
  /** 服务端业务日（Asia/Shanghai 04:00 切分）与清空纪元 */
  dayKey?: string;
  resetEpoch?: number;
}

export interface GuestChatMessagesPage {
  messages: GuestChatMessage[];
  hasMore: boolean;
  /** 服务端会话是否已结束（关闭后只读） */
  closed?: boolean;
  /** 服务端业务日与清空纪元：变化即表示缓存跨日/被 sweep 清理 */
  dayKey?: string | null;
  resetEpoch?: number | null;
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

export interface GuestChatResetEventPayload {
  storeId: string;
  dayKey?: string;
  resetEpoch?: number;
  removedSessionIds?: string[];
  removedClosedAt?: string;
}
