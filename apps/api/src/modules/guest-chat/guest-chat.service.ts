/**
 * 顾客接待聊天业务（内存态，不落库）：
 * - 顾客接口：只按游客令牌绑定的 sessionId 操作本桌；关闭后禁止收发与拉历史；
 * - 员工接口：仅本店在职员工（总部/财务/跨店 403），按本店会话维度查看、回复、标记已读；
 * - 消息幂等：同 sessionId + clientMsgId 直接返回原消息（即使刚关闭）；
 * - 引用校验：replyToMessageId 必须属于同一会话；图片必须属于当前门店 + 当前会话；
 * - 实时通知：新消息同时广播 consumer-session:{sessionId} 与 store:{storeId}；
 * - 关闭通知：桌台 CLOSED/ABANDONED 时写内存关闭标记并广播，消息保留只读直到每日 02:00 清空。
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
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { emitToConsumerSession, emitToStore } from "../../infra/socket/socket.gateway.js";
import { getAuthState } from "../employee/employee.service.js";
import { requireGuestContext } from "../consumer/consumer.auth.js";
import { storeRepo } from "../store/store.repo.js";
import { sessionRepo, type SessionWithTable } from "../session/table-session.repo.js";
import {
  parseGuestChatMultipart,
  readGuestChatMediaFile,
  saveGuestChatMediaFile,
} from "./guest-chat.media.js";
import {
  guestChatStore,
  type GuestChatMediaSnapshot,
  type GuestChatStoreCounts,
  type StoredGuestChatMessage,
  type StoredGuestChatReply,
} from "./guest-chat.store.js";
import { guestChatDayKey } from "./guest-chat.time.js";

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
  senderRoles: string[];
  kind: GuestChatKind;
  content: string | null;
  media: StaffGuestChatMediaDto | null;
  mediaId: string | null;
  replyToMessageId: string | null;
  replyTo: StaffGuestChatReplyPreview | null;
  targetSessionId: string;
  clientMsgId: string;
  createdAt: string;
}

export interface StaffGuestChatThreadSummary {
  sessionId: string;
  tableName: string;
  partySize: number;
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
}

export interface StaffGuestChatMessagesPage {
  messages: StaffGuestChatMessageDto[];
  hasMore: boolean;
  closed: boolean;
  /** 服务端时间：客户端据此识别最近一次 Asia/Shanghai 02:00 清空边界，丢弃跨日旧缓存 */
  serverTime: string;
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

function toConsumerMessageDto(message: StoredGuestChatMessage): ConsumerGuestChatMessage {
  const replyTo = message.replyTo;
  return {
    id: message.id,
    senderType: message.senderType,
    senderName: message.senderName,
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
    createdAt: message.createdAt,
  };
}

function toStaffMessageDto(
  message: StoredGuestChatMessage,
  tableName: string,
  partySize: number,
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

function resolveReplyTarget(
  sessionId: string,
  replyToMessageId: string | undefined,
): StoredGuestChatMessage | null {
  if (!replyToMessageId) return null;
  const target = guestChatStore.findMessageById(sessionId, replyToMessageId);
  if (!target) throw invalidReplyError();
  return target;
}

function resolveMediaForSend(
  sessionId: string,
  storeId: string,
  senderType: "GUEST" | "STAFF",
  mediaId: string | undefined,
): { snapshot: GuestChatMediaSnapshot; mediaId: string } {
  if (!mediaId) throw mediaInvalidError("图片消息缺 mediaId");
  const media = guestChatStore.getMedia(mediaId);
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

function paginateMessages<T extends { createdAt: string }>(
  messages: T[],
  before: string | undefined,
  limit: number,
): { page: T[]; hasMore: boolean } {
  let scoped = messages;
  if (before) {
    const beforeMs = Date.parse(before);
    if (!Number.isNaN(beforeMs)) {
      scoped = scoped.filter((message) => Date.parse(message.createdAt) < beforeMs);
    }
  }
  const hasMore = scoped.length > limit;
  const page = hasMore ? scoped.slice(scoped.length - limit) : scoped;
  return { page, hasMore };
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
  return {
    userId: ctx.userId,
    storeId,
    senderName: state.authUser.name,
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

// ============================== 顾客端 ==============================

/** `GET /consumer/chat`：本桌聊天状态（关闭也返回 200，canSend=false 表达） */
export async function getGuestChatState(): Promise<GuestChatState> {
  const guest = requireGuestContext();
  const row = await sessionForRequest(guest.sessionId);
  const store = await storeRepo.findById(guest.storeId);
  const metaClosed = guestChatStore.isSessionClosed(guest.sessionId);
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
    dayKey: guestChatDayKey(),
    resetEpoch: 0,
  };
}

/** `GET /consumer/chat/messages`：本桌历史（正序分页）；关闭后按契约返回 409 GUEST_CHAT_SESSION_CLOSED */
export async function listGuestChatMessages(
  query: GuestChatMessagesQuery,
): Promise<GuestChatMessagesPage> {
  const guest = requireGuestContext();
  const row = await sessionForRequest(guest.sessionId);
  if (!isActiveStatus(row.session.status) || guestChatStore.isSessionClosed(guest.sessionId)) {
    throw sessionClosedError();
  }
  const messages = guestChatStore.listMessages(guest.sessionId);
  const { page, hasMore } = paginateMessages(messages, query.before, query.limit);
  return {
    messages: page.map(toConsumerMessageDto),
    hasMore,
    dayKey: guestChatDayKey(),
    resetEpoch: 0,
  };
}

/** `POST /consumer/chat/messages`：顾客发消息（仅本桌、幂等、内存追加 + 双端广播） */
export async function sendGuestChatMessage(input: GuestChatSendInput): Promise<ConsumerGuestChatMessage> {
  const guest = requireGuestContext();
  const row = await sessionForRequest(guest.sessionId);
  if (row.session.storeId !== guest.storeId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "桌台会话不存在或已失效，请重新扫码", 401);
  }
  const sessionId = row.session.id;

  // 幂等优先：同 clientMsgId 重试直接返回原消息（即使刚关闭）
  const existing = guestChatStore.findMessageByClientMsgId(sessionId, input.clientMsgId);
  if (existing) {
    if (existing.senderType !== "GUEST") {
      throw new BusinessError(ERROR_CODES.CONFLICT, "clientMsgId 已被占用，请重试", 409);
    }
    return toConsumerMessageDto(existing);
  }

  if (!isActiveStatus(row.session.status) || guestChatStore.isSessionClosed(sessionId)) {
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
    const resolved = resolveMediaForSend(sessionId, guest.storeId, "GUEST", input.mediaId);
    mediaId = resolved.mediaId;
    media = resolved.snapshot;
  }

  const message: StoredGuestChatMessage = {
    id: randomUUID(),
    storeId: guest.storeId,
    sessionId,
    senderType: "GUEST",
    senderEmployeeId: null,
    senderName: null,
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
  if (!guestChatStore.appendMessage(message)) throw sessionClosedError();

  emitGuestChatMessage(message, row);
  pinoLogger.info(
    { event: "guest_chat_message_sent", storeId: guest.storeId, sessionId, messageId: message.id, kind: message.kind },
    "guest chat message sent",
  );
  return toConsumerMessageDto(message);
}

/** `POST /consumer/chat/media`：顾客上传本桌图片（只上传临时文件 + 内存元数据） */
export async function uploadGuestChatMedia(
  rawBody: unknown,
  contentType: string | undefined,
): Promise<GuestChatMediaUploadResult> {
  const guest = requireGuestContext();
  const row = await sessionForRequest(guest.sessionId);
  if (!isActiveStatus(row.session.status) || guestChatStore.isSessionClosed(guest.sessionId)) {
    throw sessionClosedError();
  }
  const parsed = await parseGuestChatMultipart(rawBody, contentType);
  if (parsed.sessionId && parsed.sessionId !== guest.sessionId) {
    throw mediaInvalidError("图片不属于当前桌台会话");
  }
  const saved = await saveGuestChatMediaFile(parsed.file);
  const mediaId = randomUUID();
  guestChatStore.saveMedia({
    id: mediaId,
    storeId: guest.storeId,
    sessionId: guest.sessionId,
    uploaderType: "GUEST",
    uploaderId: guest.guestId,
    objectKey: saved.objectKey,
    mime: parsed.file.mime,
    size: parsed.file.size,
    width: parsed.file.width,
    height: parsed.file.height,
    createdAt: new Date().toISOString(),
  });
  return {
    mediaId,
    mime: parsed.file.mime,
    width: parsed.file.width,
    height: parsed.file.height,
  };
}

/** `GET /consumer/chat/media/:id`：鉴权读取本桌媒体（不属于本桌一律 404，不泄露存在性） */
export async function readGuestChatMediaForGuest(
  mediaId: string,
): Promise<{ buffer: Buffer; mime: string }> {
  const guest = requireGuestContext();
  if (!UUID_RE.test(mediaId)) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  const media = guestChatStore.getMedia(mediaId);
  if (!media || media.storeId !== guest.storeId || media.sessionId !== guest.sessionId) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  const buffer = await readGuestChatMediaFile(media.objectKey);
  return { buffer, mime: media.mime };
}

// ============================== 员工端 ==============================

function unreadCountForEmployee(employeeId: string, sessionId: string): number {
  const readState = guestChatStore.getReadState(employeeId, sessionId);
  return guestChatStore
    .listMessages(sessionId)
    .filter(
      (message) =>
        message.senderType === "GUEST" &&
        (readState === null ||
          (guestChatStore.getMessageSeq(message.id) ?? 0) > readState.seq),
    ).length;
}

/** `GET /chat/guest/overview`：本店当前活跃且有消息的会话线程（待回复优先 + 最近消息倒序） */
export async function getGuestChatOverview(): Promise<StaffGuestChatOverview> {
  const staff = await requireGuestChatStaff();
  const [openRows, settledRows] = await Promise.all([
    sessionRepo.listWithTable(staff.storeId, "OPEN"),
    sessionRepo.listWithTable(staff.storeId, "SETTLED"),
  ]);
  const activeById = new Map<string, SessionWithTable>();
  for (const row of [...openRows, ...settledRows]) activeById.set(row.session.id, row);

  const threads: StaffGuestChatThreadSummary[] = [];
  for (const sessionId of guestChatStore.listSessionIdsByStore(staff.storeId)) {
    const row = activeById.get(sessionId);
    if (!row) continue;
    if (guestChatStore.isSessionClosed(sessionId)) continue;
    const messages = guestChatStore.listMessages(sessionId);
    if (messages.length === 0) continue;
    const last = messages[messages.length - 1]!;
    const waitingForReply = last.senderType === "GUEST";
    threads.push({
      sessionId,
      tableName: row.tableName,
      partySize: row.session.partySize,
      lastMessage: {
        kind: last.kind,
        preview: last.kind === "IMAGE" ? "[图片]" : (last.content ?? ""),
        senderType: last.senderType,
        createdAt: last.createdAt,
      },
      unreadCount: unreadCountForEmployee(staff.userId, sessionId),
      waitingForReply,
      lastAt: last.createdAt,
    });
  }

  threads.sort((a, b) => {
    if (a.waitingForReply !== b.waitingForReply) return a.waitingForReply ? -1 : 1;
    const diff = Date.parse(b.lastAt) - Date.parse(a.lastAt);
    if (diff !== 0) return diff;
    return a.sessionId.localeCompare(b.sessionId);
  });
  return {
    threads,
    totalUnread: threads.reduce((sum, thread) => sum + thread.unreadCount, 0),
    waitingCount: threads.filter((thread) => thread.waitingForReply).length,
  };
}

/** `GET /chat/guest/messages`：员工读单桌历史（关闭会话清空前只读可查，返回 closed 标记） */
export async function listGuestChatMessagesForStaff(
  query: GuestChatStaffMessagesQuery,
): Promise<StaffGuestChatMessagesPage> {
  const staff = await requireGuestChatStaff();
  const row = await staffSessionInStore(query.sessionId, staff.storeId);
  const closed =
    !isActiveStatus(row.session.status) || guestChatStore.isSessionClosed(row.session.id);
  const messages = guestChatStore.listMessages(row.session.id);
  const { page, hasMore } = paginateMessages(messages, query.before, query.limit);
  return {
    messages: page.map((message) => toStaffMessageDto(message, row.tableName, row.session.partySize)),
    hasMore,
    closed,
    serverTime: new Date().toISOString(),
  };
}

/** `POST /chat/guest/messages`：员工回复指定桌台（sessionId 必填，幂等、引用/图片同会话校验） */
export async function sendGuestChatStaffMessage(
  input: GuestChatStaffSendInput,
): Promise<StaffGuestChatMessageDto> {
  const staff = await requireGuestChatStaff();
  const row = await staffSessionInStore(input.sessionId, staff.storeId);
  const sessionId = row.session.id;

  const existing = guestChatStore.findMessageByClientMsgId(sessionId, input.clientMsgId);
  if (existing) {
    if (existing.senderType !== "STAFF") {
      throw new BusinessError(ERROR_CODES.CONFLICT, "clientMsgId 已被占用，请重试", 409);
    }
    return toStaffMessageDto(existing, row.tableName, row.session.partySize);
  }

  if (!isActiveStatus(row.session.status) || guestChatStore.isSessionClosed(sessionId)) {
    throw sessionClosedError();
  }

  const content = input.kind === "TEXT" ? (input.content ?? "").trim() : null;
  if (input.kind === "TEXT" && !content) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "消息内容不能为空", 400);
  }

  const replyTarget = resolveReplyTarget(sessionId, input.replyToMessageId);
  let mediaId: string | null = null;
  let media: GuestChatMediaSnapshot | null = null;
  if (input.kind === "IMAGE") {
    const resolved = resolveMediaForSend(sessionId, staff.storeId, "STAFF", input.mediaId);
    mediaId = resolved.mediaId;
    media = resolved.snapshot;
  }

  const message: StoredGuestChatMessage = {
    id: randomUUID(),
    storeId: staff.storeId,
    sessionId,
    senderType: "STAFF",
    senderEmployeeId: staff.userId,
    senderName: staff.senderName,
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
  if (!guestChatStore.appendMessage(message)) throw sessionClosedError();

  emitGuestChatMessage(message, row);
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
  return toStaffMessageDto(message, row.tableName, row.session.partySize);
}

/** `POST /chat/guest/read`：标记本员工对该桌已读到服务端当前时间（水位只前进不倒退） */
export async function markGuestChatRead(
  input: GuestChatStaffReadInput,
): Promise<{ sessionId: string; unreadCount: number; readAt: string }> {
  const staff = await requireGuestChatStaff();
  const row = await staffSessionInStore(input.sessionId, staff.storeId);
  const readAt = guestChatStore.markRead(staff.userId, row.session.id, new Date().toISOString());
  return {
    sessionId: row.session.id,
    unreadCount: unreadCountForEmployee(staff.userId, row.session.id),
    readAt,
  };
}

/** `POST /chat/guest/media`：员工发图上传（multipart sessionId + file；归属本店 + 目标活跃会话） */
export async function uploadGuestChatStaffMedia(
  rawBody: unknown,
  contentType: string | undefined,
): Promise<StaffGuestChatMediaUploadResult> {
  const staff = await requireGuestChatStaff();
  const parsed = await parseGuestChatMultipart(rawBody, contentType);
  const sessionId = assertUuid(parsed.sessionId, "桌台会话 ID");
  const row = await staffSessionInStore(sessionId, staff.storeId);
  if (!isActiveStatus(row.session.status) || guestChatStore.isSessionClosed(row.session.id)) {
    throw sessionClosedError();
  }
  const saved = await saveGuestChatMediaFile(parsed.file);
  const mediaId = randomUUID();
  guestChatStore.saveMedia({
    id: mediaId,
    storeId: staff.storeId,
    sessionId: row.session.id,
    uploaderType: "STAFF",
    uploaderId: staff.userId,
    objectKey: saved.objectKey,
    mime: parsed.file.mime,
    size: parsed.file.size,
    width: parsed.file.width,
    height: parsed.file.height,
    createdAt: new Date().toISOString(),
  });
  return {
    mediaId,
    mime: parsed.file.mime,
    width: parsed.file.width,
    height: parsed.file.height,
  };
}

/** `GET /chat/guest/media/:id`：员工读取本店媒体（跨店 404，不泄露存在性） */
export async function readGuestChatMediaForStaff(
  mediaId: string,
): Promise<{ buffer: Buffer; mime: string }> {
  const staff = await requireGuestChatStaff();
  if (!UUID_RE.test(mediaId)) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  const media = guestChatStore.getMedia(mediaId);
  if (!media || media.storeId !== staff.storeId) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  const buffer = await readGuestChatMediaFile(media.objectKey);
  return { buffer, mime: media.mime };
}

// ============================== 生命周期 ==============================

/**
 * 桌台关闭通知（由 table-session.service 在 CLOSED / ABANDONED 落定后调用）：
 * - 只写内存关闭标记，不删消息（员工只读可查直到每日清空）；
 * - 同时广播顾客端 consumer:chat:closed 与员工端 store:guest-chat:closed。
 */
export function notifyGuestChatSessionClosed(
  sessionId: string,
  storeId: string,
  status: "CLOSED" | "ABANDONED" = "CLOSED",
  closedAt: Date = new Date(),
): void {
  const at = closedAt.toISOString();
  guestChatStore.markSessionClosed(sessionId, storeId, status, at);
  const payload = { storeId, sessionId, status, closedAt: at };
  emitToConsumerSession(sessionId, SOCKET_EVENTS.CONSUMER_CHAT_CLOSED, payload);
  emitToStore(storeId, SOCKET_EVENTS.STORE_GUEST_CHAT_CLOSED, payload);
  pinoLogger.info(
    { event: "guest_chat_session_closed", storeId, sessionId, status },
    "guest chat session closed",
  );
}

/** 测试 / 清理任务用：重置内存并返回清掉的规模 */
export function resetGuestChatState(): GuestChatStoreCounts {
  return guestChatStore.resetAll();
}

