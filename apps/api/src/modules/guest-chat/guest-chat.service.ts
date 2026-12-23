/**
 * 顾客接待聊天业务（Redis 持久化，不落 PostgreSQL 业务表）：
 * - 顾客接口：只按游客令牌绑定的 sessionId 操作本桌；关闭后禁止收发与拉历史；
 * - 员工接口：仅本店在职员工（总部/财务/跨店 403），按本店会话维度查看、回复、标记已读；
 * - 消息幂等：同 sessionId + clientMsgId 直接返回原消息（即使刚关闭）；
 * - 引用校验：replyToMessageId 必须属于同一会话；图片必须属于当前门店 + 当前会话；
 * - 实时通知：新消息同时广播 consumer-session:{sessionId} 与 store:{storeId}；
 * - 关闭通知：桌台 CLOSED/ABANDONED 时写 Redis 关闭标记并广播，消息保留只读直到 04:00 sweep；
 * - 业务日/resetEpoch 由服务端统一生成，客户端不推算时区规则。
 */
import { randomUUID } from "node:crypto";
import {
  ERROR_CODES,
  SOCKET_EVENTS,
  isHqRole,
  type GuestChatKind,
  type GuestChatMedia,
  type GuestChatMessage as ConsumerGuestChatMessage,
  type GuestChatMessagesPage,
  type GuestChatMessagesQuery,
  type GuestChatSendInput,
  type GuestChatStaffMessagesQuery,
  type GuestChatStaffReadInput,
  type GuestChatStaffSendInput,
  type GuestChatState,
  type GuestChatThreadState,
} from "@restaurant/shared";
import { env } from "../../core/config/env.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { emitToConsumerSession, emitToStore } from "../../infra/socket/socket.gateway.js";
import { getAuthState } from "../employee/employee.service.js";
import { requireGuestContext } from "../consumer/consumer.auth.js";
import { storeRepo } from "../store/store.repo.js";
import { sessionRepo, type SessionWithTable } from "../session/table-session.repo.js";
import {
  parseGuestChatMultipartStream,
  readGuestChatMediaFile,
  saveGuestChatMediaFile,
} from "./guest-chat.media.js";
import { getGuestChatMediaStorage } from "./guest-chat.storage.js";
import {
  guestChatStore,
  type GuestChatMediaSnapshot,
  type GuestChatStoreCounts,
  type StoredGuestChatMessage,
  type StoredGuestChatReply,
} from "./guest-chat.store.js";
import { guestChatDayKey } from "./guest-chat.time.js";
import { resetGuestChatPushState, scheduleGuestChatPush } from "./guest-chat.push.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** 员工端消息 DTO（字段与 apps/mobile-app/src/modules/guest-chat/types.ts 对齐） */
export interface StaffGuestChatMediaDto {
  id: string;
  mime: string;
  width: number | null;
  height: number | null;
}

export interface StaffGuestChatReplyPreview {
  id: string;
  senderType: "GUEST" | "STAFF" | "SYSTEM";
  senderName: string | null;
  kind: GuestChatKind;
  content: string | null;
  media: StaffGuestChatMediaDto | null;
}

export interface StaffGuestChatMessageDto {
  id: string;
  sessionId: string;
  tableName: string;
  partySize: number;
  senderType: "GUEST" | "STAFF" | "SYSTEM";
  senderEmployeeId: string | null;
  senderName: string | null;
  /** 员工所属门店名称快照（顾客端/员工端统一展示门店名，不展示内部职务） */
  senderStoreName: string | null;
  senderRoles: string[];
  kind: GuestChatKind;
  content: string | null;
  media: StaffGuestChatMediaDto | null;
  mediaId: string | null;
  replyToMessageId: string | null;
  replyTo: StaffGuestChatReplyPreview | null;
  targetSessionId: string;
  clientMsgId: string;
  seq: number;
  createdAt: string;
}

export interface StaffGuestChatThreadSummary {
  sessionId: string;
  tableName: string;
  partySize: number;
  state: GuestChatThreadState;
  closedAt: string | null;
  lastMessage: {
    kind: GuestChatKind;
    preview: string;
    senderType: "GUEST" | "STAFF" | "SYSTEM";
    createdAt: string;
  } | null;
  unreadCount: number;
  waitingForReply: boolean;
  lastAt: string;
}

export interface StaffGuestChatOverview {
  threads: StaffGuestChatThreadSummary[];
  totalUnread: number;
  waitingCount: number;
  dayKey: string;
  resetEpoch: number;
}

export interface StaffGuestChatMessagesPage {
  messages: StaffGuestChatMessageDto[];
  hasMore: boolean;
  closed: boolean;
  dayKey: string;
  resetEpoch: number;
}

export interface StaffGuestChatMediaUploadResult {
  mediaId: string;
  mime: string;
  width: number | null;
  height: number | null;
}

export interface GuestChatMediaUploadResult {
  mediaId: string;
  mime: string;
  width: number | null;
  height: number | null;
}

function isActiveStatus(status: string): boolean {
  return status === "OPEN" || status === "SETTLED";
}

function sessionClosedError(): BusinessError {
  return new BusinessError(
    ERROR_CODES.GUEST_CHAT_SESSION_CLOSED,
    "本次用餐已结束，无法继续发送或查看消息",
    409,
  );
}

function quotaExceededError(): BusinessError {
  return new BusinessError(
    ERROR_CODES.GUEST_CHAT_QUOTA_EXCEEDED,
    "今日聊天消息数量已达上限，请明天再试",
    429,
  );
}

function mediaInvalidError(message = "图片格式或归属不符合要求，请重新选择"): BusinessError {
  return new BusinessError(ERROR_CODES.GUEST_CHAT_MEDIA_INVALID, message, 400);
}

function invalidReplyError(): BusinessError {
  return new BusinessError(ERROR_CODES.GUEST_CHAT_INVALID_REPLY, "引用的消息不存在或不在本会话", 400);
}

function assertUuid(value: string | null | undefined, label: string): string {
  if (!value || !UUID_RE.test(value)) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `${label}格式错误`, 400);
  }
  return value;
}

function mediaSnapshot(media: GuestChatMediaSnapshot | null): StaffGuestChatMediaDto | null {
  if (!media) return null;
  return { id: media.id, mime: media.mime, width: media.width, height: media.height };
}

function toConsumerMedia(media: GuestChatMediaSnapshot | null): GuestChatMedia | null {
  if (!media) return null;
  return { id: media.id, mime: media.mime as GuestChatMedia["mime"], width: media.width, height: media.height };
}

function toConsumerMessageDto(
  message: StoredGuestChatMessage,
  fallbackStoreName?: string | null,
): ConsumerGuestChatMessage {
  const replyTo = message.replyTo;
  return {
    id: message.id,
    senderType: message.senderType,
    senderName: message.senderName,
    senderStoreName:
      message.senderStoreName ??
      (message.senderType === "STAFF" ? (fallbackStoreName ?? null) : null),
    senderRoles: message.senderRoles,
    kind: message.kind,
    content: message.content,
    media: toConsumerMedia(message.media),
    replyTo: replyTo
      ? {
          id: replyTo.id,
          kind: replyTo.kind,
          content: replyTo.content,
          mediaId: replyTo.mediaId ?? replyTo.media?.id ?? null,
        }
      : null,
    clientMsgId: message.clientMsgId,
    seq: message.seq,
    createdAt: message.createdAt,
  };
}

function toStaffMessageDto(
  message: StoredGuestChatMessage,
  tableName: string,
  partySize: number,
  fallbackStoreName?: string | null,
): StaffGuestChatMessageDto {
  const replyTo = message.replyTo;
  return {
    id: message.id,
    sessionId: message.sessionId,
    tableName,
    partySize,
    senderType: message.senderType,
    senderEmployeeId: message.senderEmployeeId,
    senderName: message.senderName,
    senderStoreName:
      message.senderStoreName ??
      (message.senderType === "STAFF" ? (fallbackStoreName ?? null) : null),
    senderRoles: message.senderRoles,
    kind: message.kind,
    content: message.content,
    media: mediaSnapshot(message.media),
    mediaId: message.mediaId,
    replyToMessageId: message.replyToMessageId,
    replyTo: replyTo
      ? {
          id: replyTo.id,
          senderType: replyTo.senderType,
          senderName: replyTo.senderName,
          kind: replyTo.kind,
          content: replyTo.content,
          media: mediaSnapshot(replyTo.media),
        }
      : null,
    targetSessionId: message.sessionId,
    clientMsgId: message.clientMsgId,
    seq: message.seq,
    createdAt: message.createdAt,
  };
}

function buildReplySnapshot(target: StoredGuestChatMessage): StoredGuestChatReply {
  return {
    id: target.id,
    senderType: target.senderType,
    senderName: target.senderName,
    kind: target.kind,
    content: target.content,
    mediaId: target.mediaId ?? target.media?.id ?? null,
    media: target.media,
  };
}

async function resolveReplyTarget(
  sessionId: string,
  replyToMessageId: string | undefined,
): Promise<StoredGuestChatMessage | null> {
  if (!replyToMessageId) return null;
  const target = await guestChatStore.findMessageById(sessionId, replyToMessageId);
  if (!target) throw invalidReplyError();
  return target;
}

async function resolveMediaForSend(
  sessionId: string,
  storeId: string,
  senderType: "GUEST" | "STAFF",
  mediaId: string | undefined,
): Promise<{ snapshot: GuestChatMediaSnapshot; mediaId: string }> {
  if (!mediaId) throw mediaInvalidError("图片消息缺 mediaId");
  const media = await guestChatStore.getMedia(mediaId);
  if (
    !media ||
    media.storeId !== storeId ||
    media.sessionId !== sessionId ||
    media.uploaderType !== senderType
  ) {
    throw mediaInvalidError("图片不存在或不属于当前会话，请重新上传");
  }
  return {
    mediaId: media.id,
    snapshot: { id: media.id, mime: media.mime, width: media.width, height: media.height },
  };
}

function legacyPaginate<T extends { createdAt: string }>(
  messages: T[],
  before: string,
  limit: number,
): { page: T[]; hasMore: boolean } {
  let scoped = messages;
  const beforeMs = Date.parse(before);
  if (!Number.isNaN(beforeMs)) {
    scoped = scoped.filter((message) => Date.parse(message.createdAt) < beforeMs);
  }
  const hasMore = scoped.length > limit;
  const page = hasMore ? scoped.slice(scoped.length - limit) : scoped;
  return { page, hasMore };
}

/** 分页：优先 beforeSeq 游标；兼容旧 before(createdAt) 客户端 */
async function pageMessages(
  sessionId: string,
  query: { before?: string; beforeSeq?: number; limit: number },
): Promise<{ messages: StoredGuestChatMessage[]; hasMore: boolean }> {
  if (query.beforeSeq !== undefined) {
    return guestChatStore.listMessagesPage(sessionId, query.beforeSeq, query.limit);
  }
  if (query.before) {
    const all = await guestChatStore.listMessages(sessionId);
    const { page, hasMore } = legacyPaginate(all, query.before, query.limit);
    return { messages: page, hasMore };
  }
  return guestChatStore.listMessagesPage(sessionId, undefined, query.limit);
}

async function timelineMeta(): Promise<{ dayKey: string; resetEpoch: number }> {
  const resetEpoch = await guestChatStore.getResetEpoch();
  return { dayKey: guestChatDayKey(), resetEpoch };
}

async function sessionForRequest(sessionId: string): Promise<SessionWithTable> {
  const row = await sessionRepo.findWithTable(sessionId);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
  return row;
}

/** 员工端权限：仅本店在职员工（总部/财务/跨店一律 403） */
export async function requireGuestChatStaff(): Promise<{
  userId: string;
  storeId: string;
  senderName: string;
  senderStoreName: string;
  senderRoles: string[];
}> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const state = await getAuthState(ctx.userId);
  if (!state || state.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "仅在职员工可以使用顾客接待", 403);
  }
  const roles = state.authUser.roles;
  if (roles.some((role) => isHqRole(role))) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "总部/财务账号不开放顾客接待", 403);
  }
  const storeId = ctx.storeId;
  if (!storeId || state.authUser.storeId !== storeId) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "仅本店在职员工可以使用顾客接待", 403);
  }
  const store = await storeRepo.findById(storeId);
  return {
    userId: ctx.userId,
    storeId,
    senderName: state.authUser.name,
    senderStoreName: store?.name ?? "",
    senderRoles: [...roles],
  };
}

async function staffSessionInStore(
  sessionId: string,
  storeId: string,
): Promise<SessionWithTable> {
  assertUuid(sessionId, "桌台会话 ID");
  const row = await sessionRepo.findWithTable(sessionId);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
  if (row.session.storeId !== storeId) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "无权访问其他门店的顾客接待", 403);
  }
  return row;
}

function emitGuestChatMessage(
  message: StoredGuestChatMessage,
  row: SessionWithTable,
): void {
  const consumerDto = toConsumerMessageDto(message);
  const staffDto = toStaffMessageDto(message, row.tableName, row.session.partySize);
  emitToConsumerSession(message.sessionId, SOCKET_EVENTS.CONSUMER_CHAT_MESSAGE, {
    storeId: message.storeId,
    sessionId: message.sessionId,
    message: consumerDto,
  });
  emitToStore(message.storeId, SOCKET_EVENTS.STORE_GUEST_CHAT_MESSAGE, {
    storeId: message.storeId,
    sessionId: message.sessionId,
    message: staffDto,
  });
}

function appendOptions(): { sessionMsgDailyLimit: number; dayKey: string } {
  return {
    sessionMsgDailyLimit: env.GUEST_CHAT_SESSION_MSG_DAILY_LIMIT,
    dayKey: guestChatDayKey(),
  };
}

function pendingMediaTtlSeconds(): number {
  // +5 分钟宽限：确保 30 分钟回收任务按 createdAt 扫到 PENDING 时，元数据还没被 TTL 删除，能拿到 objectKey 删文件
  return Math.max(60, Math.ceil(env.GUEST_CHAT_MEDIA_PENDING_TTL_MS / 1000)) + 300;
}

function mediaQuotaError(result: {
  status: "SESSION_COUNT" | "SESSION_BYTES" | "STORE_COUNT" | "STORE_BYTES";
}): BusinessError {
  const message =
    result.status === "STORE_COUNT" || result.status === "STORE_BYTES"
      ? "门店今日图片发送量已达上限，请明天再试"
      : "本桌今日图片数量或容量已达上限，请明天再试";
  return new BusinessError(ERROR_CODES.GUEST_CHAT_QUOTA_EXCEEDED, message, 429);
}

/**
 * 图片上传统一落盘：磁盘水位熔断 → 原子预占会话/门店日配额 → 写对象存储 → 写 Redis PENDING 元数据。
 * 任一步失败回滚已写对象与已预占配额，避免泄漏存储空间或额度。
 */
async function persistGuestChatUpload(input: {
  storeId: string;
  sessionId: string;
  uploaderType: "GUEST" | "STAFF";
  uploaderId: string;
  file: Awaited<ReturnType<typeof parseGuestChatMultipartStream>>["file"];
}): Promise<GuestChatMediaUploadResult> {
  const freeRatio = await getGuestChatMediaStorage().freeSpaceRatio();
  if (freeRatio !== null && freeRatio < env.GUEST_CHAT_DISK_MIN_FREE_RATIO) {
    throw new BusinessError(
      ERROR_CODES.GUEST_CHAT_QUOTA_EXCEEDED,
      "服务器存储空间不足，暂时无法发送图片，请稍后再试",
      429,
    );
  }
  const dayKey = guestChatDayKey();
  const reserved = await guestChatStore.reserveMediaQuota(
    input.sessionId,
    input.storeId,
    dayKey,
    input.file.size,
    {
      sessionCount: env.GUEST_CHAT_SESSION_MEDIA_DAILY_LIMIT,
      sessionBytes: env.GUEST_CHAT_SESSION_MEDIA_DAILY_BYTES,
      storeCount: env.GUEST_CHAT_STORE_MEDIA_DAILY_LIMIT,
      storeBytes: env.GUEST_CHAT_STORE_MEDIA_DAILY_BYTES,
    },
  );
  if (reserved.status !== "OK") throw mediaQuotaError(reserved);

  let saved: { objectKey: string } | null = null;
  const mediaId = randomUUID();
  try {
    saved = await saveGuestChatMediaFile(input.file, {
      storeId: input.storeId,
      sessionId: input.sessionId,
    });
    await guestChatStore.saveMedia(
      {
        id: mediaId,
        storeId: input.storeId,
        sessionId: input.sessionId,
        uploaderType: input.uploaderType,
        uploaderId: input.uploaderId,
        objectKey: saved.objectKey,
        mime: input.file.mime,
        size: input.file.size,
        width: input.file.width,
        height: input.file.height,
        status: "PENDING",
        createdAt: new Date().toISOString(),
      },
      pendingMediaTtlSeconds(),
    );
  } catch (err) {
    if (saved) {
      await deleteGuestChatMediaObjectSafe(saved.objectKey);
    }
    await guestChatStore
      .releaseMediaQuota(input.sessionId, input.storeId, dayKey, input.file.size)
      .catch(() => {});
    throw err;
  }
  return {
    mediaId,
    mime: input.file.mime,
    width: input.file.width,
    height: input.file.height,
  };
}

async function deleteGuestChatMediaObjectSafe(objectKey: string): Promise<void> {
  try {
    await getGuestChatMediaStorage().deleteObjects([objectKey]);
  } catch (err) {
    pinoLogger.warn({ err, objectKey }, "guest chat media object cleanup failed");
  }
}

// ============================== 顾客端 ==============================

/** `GET /consumer/chat`：本桌聊天状态（关闭也返回 200，canSend=false 表达） */
export async function getGuestChatState(): Promise<GuestChatState> {
  const guest = requireGuestContext();
  const row = await sessionForRequest(guest.sessionId);
  const [store, metaClosed, timeline] = await Promise.all([
    storeRepo.findById(guest.storeId),
    guestChatStore.isSessionClosed(guest.sessionId),
    timelineMeta(),
  ]);
  const active = isActiveStatus(row.session.status) && !metaClosed;
  return {
    enabled: true,
    storeName: store?.name ?? "",
    sessionId: row.session.id,
    tableName: row.tableName,
    partySize: row.session.partySize,
    status: row.session.status as GuestChatState["status"],
    canSend: active,
    closedAt: row.session.closedAt?.toISOString() ?? null,
    dayKey: timeline.dayKey,
    resetEpoch: timeline.resetEpoch,
  };
}

/** `GET /consumer/chat/messages`：本桌历史（正序分页）；关闭后按契约返回 409 GUEST_CHAT_SESSION_CLOSED */
export async function listGuestChatMessages(
  query: GuestChatMessagesQuery,
): Promise<GuestChatMessagesPage> {
  const guest = requireGuestContext();
  const row = await sessionForRequest(guest.sessionId);
  if (!isActiveStatus(row.session.status) || (await guestChatStore.isSessionClosed(guest.sessionId))) {
    throw sessionClosedError();
  }
  const [store, { messages, hasMore }, timeline] = await Promise.all([
    storeRepo.findById(guest.storeId),
    pageMessages(guest.sessionId, query),
    timelineMeta(),
  ]);
  return {
    messages: messages.map((message) => toConsumerMessageDto(message, store?.name)),
    hasMore,
    dayKey: timeline.dayKey,
    resetEpoch: timeline.resetEpoch,
  };
}

/** `POST /consumer/chat/messages`：顾客发消息（仅本桌、幂等、Redis 追加 + 双端广播） */
export async function sendGuestChatMessage(input: GuestChatSendInput): Promise<ConsumerGuestChatMessage> {
  const guest = requireGuestContext();
  const row = await sessionForRequest(guest.sessionId);
  if (row.session.storeId !== guest.storeId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "桌台会话不存在或已失效，请重新扫码", 401);
  }
  const sessionId = row.session.id;

  // 幂等优先：同 clientMsgId 重试直接返回原消息（即使刚关闭）
  const existing = await guestChatStore.findMessageByClientMsgId(sessionId, input.clientMsgId);
  if (existing) {
    if (existing.senderType !== "GUEST") {
      throw new BusinessError(ERROR_CODES.CONFLICT, "clientMsgId 已被占用，请重试", 409);
    }
    return toConsumerMessageDto(existing);
  }

  if (!isActiveStatus(row.session.status) || (await guestChatStore.isSessionClosed(sessionId))) {
    throw sessionClosedError();
  }

  const content = input.kind === "TEXT" ? (input.content ?? "").trim() : null;
  if (input.kind === "TEXT" && !content) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "消息内容不能为空", 400);
  }

  // 顾客端契约不含引用入参（引用由员工端回复使用）
  let mediaId: string | null = null;
  let media: GuestChatMediaSnapshot | null = null;
  if (input.kind === "IMAGE") {
    const resolved = await resolveMediaForSend(sessionId, guest.storeId, "GUEST", input.mediaId);
    mediaId = resolved.mediaId;
    media = resolved.snapshot;
  }

  const draft: Omit<StoredGuestChatMessage, "seq"> = {
    id: randomUUID(),
    storeId: guest.storeId,
    sessionId,
    senderType: "GUEST",
    senderEmployeeId: null,
    senderName: null,
    senderStoreName: null,
    senderRoles: [],
    kind: input.kind,
    content,
    mediaId,
    media,
    replyToMessageId: null,
    replyTo: null,
    clientMsgId: input.clientMsgId,
    createdAt: new Date().toISOString(),
  };
  const appended = await guestChatStore.appendMessage(draft, appendOptions());
  if (appended.status === "CLOSED" || appended.status === "STORE_MISMATCH") {
    throw sessionClosedError();
  }
  if (appended.status === "QUOTA") throw quotaExceededError();
  if (appended.status === "DUPLICATE") {
    if (appended.message.senderType !== "GUEST") {
      throw new BusinessError(ERROR_CODES.CONFLICT, "clientMsgId 已被占用，请重试", 409);
    }
    return toConsumerMessageDto(appended.message);
  }

  const message = appended.message;
  if (mediaId) {
    await guestChatStore.attachMedia(mediaId, sessionId, message.id).catch((err) => {
      pinoLogger.warn({ err, mediaId, sessionId }, "guest chat media attach failed");
    });
  }
  emitGuestChatMessage(message, row);
  void scheduleGuestChatPush({ sessionId, storeId: guest.storeId, seq: message.seq }).catch((err) => {
    pinoLogger.warn({ err, sessionId }, "guest chat push schedule failed (ignored)");
  });
  pinoLogger.info(
    { event: "guest_chat_message_sent", storeId: guest.storeId, sessionId, messageId: message.id, kind: message.kind },
    "guest chat message sent",
  );
  return toConsumerMessageDto(message);
}

/** `POST /consumer/chat/media`：顾客上传本桌图片（busboy 流式解析 + 配额 + PENDING 元数据） */
export async function uploadGuestChatMedia(
  stream: NodeJS.ReadableStream,
  contentType: string | undefined,
): Promise<GuestChatMediaUploadResult> {
  const guest = requireGuestContext();
  const row = await sessionForRequest(guest.sessionId);
  if (!isActiveStatus(row.session.status) || (await guestChatStore.isSessionClosed(guest.sessionId))) {
    throw sessionClosedError();
  }
  const parsed = await parseGuestChatMultipartStream(stream, contentType);
  if (parsed.sessionId && parsed.sessionId !== guest.sessionId) {
    throw mediaInvalidError("图片不属于当前桌台会话");
  }
  return persistGuestChatUpload({
    storeId: guest.storeId,
    sessionId: guest.sessionId,
    uploaderType: "GUEST",
    uploaderId: guest.guestId,
    file: parsed.file,
  });
}

/** `GET /consumer/chat/media/:id`：鉴权读取本桌媒体（不属于本桌一律 404，不泄露存在性） */
export async function readGuestChatMediaForGuest(
  mediaId: string,
): Promise<{ buffer: Buffer; mime: string }> {
  const guest = requireGuestContext();
  if (!UUID_RE.test(mediaId)) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  const media = await guestChatStore.getMedia(mediaId);
  if (!media || media.storeId !== guest.storeId || media.sessionId !== guest.sessionId) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  const buffer = await readGuestChatMediaFile(media.objectKey);
  return { buffer, mime: media.mime };
}

// ============================== 员工端 ==============================

/** `GET /chat/guest/overview`：本店线程（接待中 + 当天已结束）；待回复优先 + 最近消息倒序 */
export async function getGuestChatOverview(): Promise<StaffGuestChatOverview> {
  const staff = await requireGuestChatStaff();
  const [sessionIds, timeline] = await Promise.all([
    guestChatStore.listSessionIdsByStore(staff.storeId),
    timelineMeta(),
  ]);
  if (sessionIds.length === 0) {
    return { threads: [], totalUnread: 0, waitingCount: 0, ...timeline };
  }

  const rows = await sessionRepo.listWithTableByIds(sessionIds);
  const rowById = new Map(rows.map((row) => [row.session.id, row]));
  const metas = await Promise.all(sessionIds.map((id) => guestChatStore.getSessionMeta(id)));

  const threads: StaffGuestChatThreadSummary[] = [];
  for (let i = 0; i < sessionIds.length; i += 1) {
    const sessionId = sessionIds[i]!;
    const meta = metas[i];
    const row = rowById.get(sessionId);
    if (!meta || !row) continue;
    if (!meta.lastKind && (meta.seq ?? 0) === 0) continue;
    const rowClosed = !isActiveStatus(row.session.status);
    const closed = meta.closed || rowClosed;
    const state: GuestChatThreadState = closed ? "CLOSED" : "ACTIVE";
    const closedAt = meta.closedAt ?? row.session.closedAt?.toISOString() ?? null;
    const lastSenderType = meta.lastSenderType ?? "GUEST";
    const lastAt = meta.lastAt ?? row.session.updatedAt.toISOString();
    const waitingForReply = state === "ACTIVE" && lastSenderType === "GUEST";
    const unreadCount =
      state === "ACTIVE" ? await guestChatStore.countUnread(staff.userId, sessionId) : 0;
    threads.push({
      sessionId,
      tableName: row.tableName,
      partySize: row.session.partySize,
      state,
      closedAt,
      lastMessage: meta.lastKind
        ? {
            kind: meta.lastKind,
            preview: meta.lastPreview ?? (meta.lastKind === "IMAGE" ? "[图片]" : ""),
            senderType: lastSenderType,
            createdAt: lastAt,
          }
        : null,
      unreadCount,
      waitingForReply,
      lastAt,
    });
  }

  threads.sort((a, b) => {
    // 接待中在前；同为接待中时待回复优先、最近消息倒序；已结束按最近关闭/消息倒序
    if (a.state !== b.state) return a.state === "ACTIVE" ? -1 : 1;
    if (a.waitingForReply !== b.waitingForReply) return a.waitingForReply ? -1 : 1;
    const diff = Date.parse(b.lastAt) - Date.parse(a.lastAt);
    if (diff !== 0) return diff;
    return a.sessionId.localeCompare(b.sessionId);
  });
  const activeThreads = threads.filter((thread) => thread.state === "ACTIVE");
  return {
    threads,
    totalUnread: activeThreads.reduce((sum, thread) => sum + thread.unreadCount, 0),
    waitingCount: activeThreads.filter((thread) => thread.waitingForReply).length,
    ...timeline,
  };
}

/** `GET /chat/guest/messages`：员工读单桌历史（关闭会话清空前只读可查，返回 closed 标记） */
export async function listGuestChatMessagesForStaff(
  query: GuestChatStaffMessagesQuery,
): Promise<StaffGuestChatMessagesPage> {
  const staff = await requireGuestChatStaff();
  const row = await staffSessionInStore(query.sessionId, staff.storeId);
  const [closedByRedis, page, timeline, store] = await Promise.all([
    guestChatStore.isSessionClosed(row.session.id),
    pageMessages(row.session.id, query),
    timelineMeta(),
    storeRepo.findById(staff.storeId),
  ]);
  const closed = !isActiveStatus(row.session.status) || closedByRedis;
  return {
    messages: page.messages.map((message) =>
      toStaffMessageDto(
        message,
        row.tableName,
        row.session.partySize,
        store?.name ?? staff.senderStoreName,
      ),
    ),
    hasMore: page.hasMore,
    closed,
    ...timeline,
  };
}

/** `POST /chat/guest/messages`：员工回复指定桌台（sessionId 必填，幂等、引用/图片同会话校验） */
export async function sendGuestChatStaffMessage(
  input: GuestChatStaffSendInput,
): Promise<StaffGuestChatMessageDto> {
  const staff = await requireGuestChatStaff();
  const row = await staffSessionInStore(input.sessionId, staff.storeId);
  const sessionId = row.session.id;

  const existing = await guestChatStore.findMessageByClientMsgId(sessionId, input.clientMsgId);
  if (existing) {
    if (existing.senderType !== "STAFF") {
      throw new BusinessError(ERROR_CODES.CONFLICT, "clientMsgId 已被占用，请重试", 409);
    }
    return toStaffMessageDto(existing, row.tableName, row.session.partySize, staff.senderStoreName);
  }

  if (!isActiveStatus(row.session.status) || (await guestChatStore.isSessionClosed(sessionId))) {
    throw sessionClosedError();
  }

  const content = input.kind === "TEXT" ? (input.content ?? "").trim() : null;
  if (input.kind === "TEXT" && !content) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "消息内容不能为空", 400);
  }

  const replyTarget = await resolveReplyTarget(sessionId, input.replyToMessageId);
  let mediaId: string | null = null;
  let media: GuestChatMediaSnapshot | null = null;
  if (input.kind === "IMAGE") {
    const resolved = await resolveMediaForSend(sessionId, staff.storeId, "STAFF", input.mediaId);
    mediaId = resolved.mediaId;
    media = resolved.snapshot;
  }

  const draft: Omit<StoredGuestChatMessage, "seq"> = {
    id: randomUUID(),
    storeId: staff.storeId,
    sessionId,
    senderType: "STAFF",
    senderEmployeeId: staff.userId,
    senderName: staff.senderName,
    senderStoreName: staff.senderStoreName || null,
    senderRoles: staff.senderRoles,
    kind: input.kind,
    content,
    mediaId,
    media,
    replyToMessageId: replyTarget?.id ?? null,
    replyTo: replyTarget ? buildReplySnapshot(replyTarget) : null,
    clientMsgId: input.clientMsgId,
    createdAt: new Date().toISOString(),
  };
  const appended = await guestChatStore.appendMessage(draft, appendOptions());
  if (appended.status === "CLOSED" || appended.status === "STORE_MISMATCH") {
    throw sessionClosedError();
  }
  if (appended.status === "QUOTA") throw quotaExceededError();
  if (appended.status === "DUPLICATE") {
    if (appended.message.senderType !== "STAFF") {
      throw new BusinessError(ERROR_CODES.CONFLICT, "clientMsgId 已被占用，请重试", 409);
    }
    return toStaffMessageDto(
      appended.message,
      row.tableName,
      row.session.partySize,
      staff.senderStoreName,
    );
  }

  const message = appended.message;
  if (mediaId) {
    await guestChatStore.attachMedia(mediaId, sessionId, message.id).catch((err) => {
      pinoLogger.warn({ err, mediaId, sessionId }, "guest chat media attach failed");
    });
  }
  emitGuestChatMessage(message, row);
  void resetGuestChatPushState(sessionId).catch((err) => {
    pinoLogger.warn({ err, sessionId }, "guest chat push reset failed (ignored)");
  });
  pinoLogger.info(
    {
      event: "guest_chat_staff_reply",
      storeId: staff.storeId,
      sessionId,
      messageId: message.id,
      employeeId: staff.userId,
      kind: message.kind,
    },
    "guest chat staff reply sent",
  );
  return toStaffMessageDto(message, row.tableName, row.session.partySize, staff.senderStoreName);
}

/** `POST /chat/guest/read`：标记本员工对该桌已读到服务端当前 seq（水位只前进不倒退） */
export async function markGuestChatRead(
  input: GuestChatStaffReadInput,
): Promise<{ sessionId: string; unreadCount: number; readAt: string }> {
  const staff = await requireGuestChatStaff();
  const row = await staffSessionInStore(input.sessionId, staff.storeId);
  const readAt = await guestChatStore.markRead(
    staff.userId,
    row.session.id,
    new Date().toISOString(),
  );
  return {
    sessionId: row.session.id,
    unreadCount: await guestChatStore.countUnread(staff.userId, row.session.id),
    readAt,
  };
}

/** `POST /chat/guest/media`：员工发图上传（multipart sessionId + file；归属本店 + 目标活跃会话） */
export async function uploadGuestChatStaffMedia(
  stream: NodeJS.ReadableStream,
  contentType: string | undefined,
): Promise<StaffGuestChatMediaUploadResult> {
  const staff = await requireGuestChatStaff();
  const parsed = await parseGuestChatMultipartStream(stream, contentType);
  const sessionId = assertUuid(parsed.sessionId, "桌台会话 ID");
  const row = await staffSessionInStore(sessionId, staff.storeId);
  if (!isActiveStatus(row.session.status) || (await guestChatStore.isSessionClosed(row.session.id))) {
    throw sessionClosedError();
  }
  return persistGuestChatUpload({
    storeId: staff.storeId,
    sessionId: row.session.id,
    uploaderType: "STAFF",
    uploaderId: staff.userId,
    file: parsed.file,
  });
}

/** `GET /chat/guest/media/:id`：员工读取本店媒体（跨店 404，不泄露存在性） */
export async function readGuestChatMediaForStaff(
  mediaId: string,
): Promise<{ buffer: Buffer; mime: string }> {
  const staff = await requireGuestChatStaff();
  if (!UUID_RE.test(mediaId)) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  const media = await guestChatStore.getMedia(mediaId);
  if (!media || media.storeId !== staff.storeId) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  const buffer = await readGuestChatMediaFile(media.objectKey);
  return { buffer, mime: media.mime };
}

// ============================== 生命周期 ==============================

/**
 * 桌台关闭通知（由 table-session.service 在 CLOSED / ABANDONED 落定后调用）：
 * - 写 Redis 关闭标记，不删消息（员工只读可查直到 04:00 sweep）；
 * - 同时广播顾客端 consumer:chat:closed 与员工端 store:guest-chat:closed；
 * - Redis 异常只记日志不抛出：DB 已是关闭态，列表/读取仍按 DB 关闭态处理。
 */
export async function notifyGuestChatSessionClosed(
  sessionId: string,
  storeId: string,
  status: "CLOSED" | "ABANDONED" = "CLOSED",
  closedAt: Date = new Date(),
): Promise<void> {
  const at = closedAt.toISOString();
  try {
    await guestChatStore.markSessionClosed(sessionId, storeId, status, at);
  } catch (err) {
    pinoLogger.warn({ err, storeId, sessionId }, "guest chat mark closed failed (kept DB closed)");
  }
  const payload = { storeId, sessionId, status, closedAt: at };
  void resetGuestChatPushState(sessionId).catch(() => undefined);
  emitToConsumerSession(sessionId, SOCKET_EVENTS.CONSUMER_CHAT_CLOSED, payload);
  emitToStore(storeId, SOCKET_EVENTS.STORE_GUEST_CHAT_CLOSED, payload);
  pinoLogger.info(
    { event: "guest_chat_session_closed", storeId, sessionId, status },
    "guest chat session closed",
  );
}

/** 测试 / 清理任务用：重置 Redis 并返回清掉的规模 */
export async function resetGuestChatState(): Promise<GuestChatStoreCounts> {
  return guestChatStore.resetAll();
}