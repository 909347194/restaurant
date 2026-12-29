/**
 * 门店咨询（联系门店）服务：独立于桌会话的售前聊天线程。
 * - 线程存于现有 guest-chat Redis 存储，meta.scope=STORE、guestLabel、30 天滑动 TTL；
 * - 顾客用 typ=store_inquiry 的线程令牌鉴权；员工仍走本店在职员工校验；
 * - 不写桌会话、不生成订单、不进入 KDS；员工总览从 store-inquiry.overview 汇入。
 */
import { randomUUID } from "node:crypto";
import {
  ERROR_CODES,
  SOCKET_EVENTS,
  STORE_INQUIRY_REDIS_TTL_SECONDS,
  type GuestChatMessage as ConsumerGuestChatMessage,
  type GuestChatMessagesPage,
  type GuestChatMessagesQuery,
  type GuestChatSendInput,
  type GuestChatState,
  type StoreInquiryThreadResult,
} from "@restaurant/shared";
import { env } from "../../core/config/env.js";
import { signStoreInquiryToken } from "../../core/auth/guest-jwt.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { consumeRateLimit } from "../../core/middleware/rate-limit.js";
import { emitToConsumerInquiry, emitToStore } from "../../infra/socket/socket.gateway.js";
import { loadStoreConsumerSettings } from "../consumer/consumer.config.service.js";
import { requireStoreInquiryContext } from "../consumer/consumer.auth.js";
import {
  parseGuestChatMultipartStream,
  readGuestChatMediaFile,
} from "../guest-chat/guest-chat.media.js";
import {
  persistGuestChatUpload,
  requireGuestChatStaff,
  timelineMeta,
  toConsumerMessageDto,
  toStaffMessageDto,
  type StaffGuestChatMessageDto,
} from "../guest-chat/guest-chat.service.js";
import {
  resetStoreInquiryPushState,
  scheduleStoreInquiryPush,
} from "../guest-chat/guest-chat.push.js";
import {
  guestChatStore,
  type StoredGuestChatMessage,
  type StoredGuestChatReply,
  type StoredGuestChatSessionMeta,
} from "../guest-chat/guest-chat.store.js";
import { storeRepo } from "../store/store.repo.js";

export interface StoreInquiryMediaUploadResult {
  mediaId: string;
  mime: string;
  width: number | null;
  height: number | null;
}

export interface StoreInquiryStaffSendInput extends GuestChatSendInput {
  threadId: string;
  replyToMessageId?: string;
}

export interface StoreInquiryStaffMessagePage {
  threadId: string;
  guestLabel: string;
  state: "ACTIVE" | "CLOSED";
  /** 统一只读标记：线程已被关闭，或门店已关闭「联系门店」开关（App 据此隐藏输入区并展示只读） */
  closed: boolean;
  closedAt: string | null;
  messages: StaffGuestChatMessageDto[];
  hasMore: boolean;
  dayKey: string;
  resetEpoch: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function quotaExceededError(): BusinessError {
  return new BusinessError(
    ERROR_CODES.GUEST_CHAT_QUOTA_EXCEEDED,
    "今日咨询消息数量已达上限，请明天再试",
    429,
  );
}

function mediaInvalidError(message = "图片格式或归属不符合要求，请重新选择"): BusinessError {
  return new BusinessError(ERROR_CODES.GUEST_CHAT_MEDIA_INVALID, message, 400);
}

function closedError(message = "本次门店咨询已结束，如需帮助请重新发起"): BusinessError {
  return new BusinessError(ERROR_CODES.GUEST_CHAT_SESSION_CLOSED, message, 409);
}

function disabledError(message = "门店暂未开放在线咨询，请直接致电门店"): BusinessError {
  return new BusinessError(ERROR_CODES.STORE_INQUIRY_DISABLED, message, 409);
}

function expiredError(): BusinessError {
  return new BusinessError(ERROR_CODES.UNAUTHORIZED, "咨询已过期，请重新联系门店", 401);
}

async function activeInquiryMeta(threadId: string, storeId: string): Promise<StoredGuestChatSessionMeta> {
  const meta = await guestChatStore.getSessionMeta(threadId);
  if (!meta || meta.storeId !== storeId || meta.scope !== "STORE") throw expiredError();
  return meta;
}

async function appendOptions(meta: StoredGuestChatSessionMeta): Promise<{
  sessionMsgDailyLimit: number;
  dayKey: string;
  scope: "STORE";
  ttlSeconds: number;
  guestLabel: string;
}> {
  const { dayKey } = await timelineMeta();
  return {
    sessionMsgDailyLimit: env.GUEST_CHAT_SESSION_MSG_DAILY_LIMIT,
    dayKey,
    scope: "STORE",
    ttlSeconds: STORE_INQUIRY_REDIS_TTL_SECONDS,
    guestLabel: meta.guestLabel ?? "门店访客",
  };
}

async function resolveInquiryMediaForSend(
  threadId: string,
  storeId: string,
  senderType: "GUEST" | "STAFF",
  mediaId: string | undefined,
): Promise<{ mediaId: string; snapshot: NonNullable<StoredGuestChatMessage["media"]> }> {
  if (!mediaId) throw mediaInvalidError("图片消息缺 mediaId");
  const media = await guestChatStore.getMedia(mediaId);
  if (
    !media ||
    media.storeId !== storeId ||
    media.sessionId !== threadId ||
    media.uploaderType !== senderType
  ) {
    throw mediaInvalidError("图片不存在或不属于当前咨询，请重新上传");
  }
  return {
    mediaId: media.id,
    snapshot: { id: media.id, mime: media.mime, width: media.width, height: media.height },
  };
}

function emitInquiryMessage(message: StoredGuestChatMessage, meta: StoredGuestChatSessionMeta, storeName: string): void {
  const guestLabel = meta.guestLabel ?? "门店访客";
  const consumerDto = toConsumerMessageDto(message, storeName);
  const staffDto = toStaffMessageDto(message, guestLabel, 0, storeName);
  emitToConsumerInquiry(message.sessionId, SOCKET_EVENTS.CONSUMER_CHAT_MESSAGE, {
    storeId: message.storeId,
    sessionId: message.sessionId,
    message: consumerDto,
  });
  emitToStore(message.storeId, SOCKET_EVENTS.STORE_INQUIRY_CHAT_MESSAGE, {
    storeId: message.storeId,
    threadId: message.sessionId,
    sessionId: message.sessionId,
    guestLabel,
    message: staffDto,
  });
}

// ============================== 顾客端 ==============================

/** `POST /consumer/store-chat/threads`：按门店创建空咨询线程并签发 30 天咨询令牌 */
export async function createStoreInquiryThread(input: {
  storeId: string;
  channel?: "H5" | "WECHAT_MINI" | "ALIPAY_MINI" | "DOUYIN_MINI";
  memberId?: string | null;
}): Promise<StoreInquiryThreadResult> {
  const store = await storeRepo.findById(input.storeId);
  if (!store || store.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在或已停业", 404);
  }
  const settings = await loadStoreConsumerSettings(store.id);
  if (!settings.inquiryEnabled) throw disabledError();

  // 单店每日新建线程兜底上限：即使攻击者轮换出口 IP，也不能把单店线程无上限写入 Redis
  if (env.GUEST_CHAT_RATE_LIMIT_ENABLED) {
    const dailyBudget = await consumeRateLimit(
      "store-inquiry-create-store",
      store.id,
      env.STORE_INQUIRY_CREATE_PER_STORE_DAY,
      24 * 60 * 60 * 1000,
    );
    if (!dailyBudget.allowed) {
      pinoLogger.warn(
        { event: "store_inquiry_store_create_limit", storeId: store.id },
        "store inquiry daily thread creation limit reached",
      );
      throw new BusinessError(ERROR_CODES.RATE_LIMITED, "当前咨询人数较多，请稍后再试", 429);
    }
  }

  const threadId = randomUUID();
  const guestId = randomUUID();
  const guestLabel = `访客 ${guestId.slice(0, 4).toUpperCase()}`;
  const ok = await guestChatStore.ensureSessionMeta(threadId, {
    storeId: store.id,
    scope: "STORE",
    guestLabel,
    ttlSeconds: STORE_INQUIRY_REDIS_TTL_SECONDS,
  });
  if (!ok) throw new BusinessError(ERROR_CODES.CONFLICT, "创建咨询失败，请重试", 409);
  const signed = signStoreInquiryToken({
    guestId,
    storeId: store.id,
    threadId,
    memberId: input.memberId ?? null,
    channel: input.channel,
  });
  return {
    threadId,
    storeId: store.id,
    guestLabel,
    token: signed.token,
    expiresAt: signed.expiresAt,
  };
}

/** `GET /consumer/store-chat`：本咨询线程状态（门店关闭开关后只读，canSend=false） */
export async function getStoreInquiryState(): Promise<GuestChatState> {
  const guest = requireStoreInquiryContext();
  const meta = await activeInquiryMeta(guest.threadId, guest.storeId);
  const [store, settings, timeline] = await Promise.all([
    storeRepo.findById(guest.storeId),
    loadStoreConsumerSettings(guest.storeId),
    timelineMeta(),
  ]);
  const active = settings.inquiryEnabled && !meta.closed;
  return {
    enabled: settings.inquiryEnabled,
    storeName: store?.name ?? "",
    sessionId: guest.threadId,
    tableName: meta.guestLabel ?? "门店咨询",
    partySize: 0,
    status: active ? "OPEN" : "CLOSED",
    canSend: active,
    closedAt: meta.closedAt ?? (active ? null : new Date().toISOString()),
    dayKey: timeline.dayKey,
    resetEpoch: timeline.resetEpoch,
  };
}

/** `GET /consumer/store-chat/messages`：本线程历史（关闭/门店暂关后仍可只读查看） */
export async function listStoreInquiryMessages(
  query: GuestChatMessagesQuery,
): Promise<GuestChatMessagesPage> {
  const guest = requireStoreInquiryContext();
  await activeInquiryMeta(guest.threadId, guest.storeId);
  const [store, page, timeline] = await Promise.all([
    storeRepo.findById(guest.storeId),
    guestChatStore.listMessagesPage(guest.threadId, query.beforeSeq, query.limit),
    timelineMeta(),
  ]);
  return {
    messages: page.messages.map((message) => toConsumerMessageDto(message, store?.name)),
    hasMore: page.hasMore,
    dayKey: timeline.dayKey,
    resetEpoch: timeline.resetEpoch,
  };
}

/** `POST /consumer/store-chat/messages`：顾客发消息（幂等、30 天 TTL、双端广播） */
export async function sendStoreInquiryMessage(
  input: GuestChatSendInput,
): Promise<ConsumerGuestChatMessage> {
  const guest = requireStoreInquiryContext();
  const meta = await activeInquiryMeta(guest.threadId, guest.storeId);
  const threadId = guest.threadId;

  const existing = await guestChatStore.findMessageByClientMsgId(threadId, input.clientMsgId);
  if (existing) {
    if (existing.senderType !== "GUEST") {
      throw new BusinessError(ERROR_CODES.CONFLICT, "clientMsgId 已被占用，请重试", 409);
    }
    return toConsumerMessageDto(existing);
  }

  const settings = await loadStoreConsumerSettings(guest.storeId);
  if (!settings.inquiryEnabled) throw disabledError();
  if (meta.closed) throw closedError();

  // 单店每分钟顾客消息总量：即使攻击者用多 IP 肉鸡绕过单 IP/单线程限流，也不能无上限刷爆单店收件箱
  if (env.GUEST_CHAT_RATE_LIMIT_ENABLED) {
    const storeSendBudget = await consumeRateLimit(
      "store-inquiry-send-store",
      guest.storeId,
      env.STORE_INQUIRY_STORE_SEND_PER_MINUTE,
      60_000,
    );
    if (!storeSendBudget.allowed) {
      pinoLogger.warn(
        { event: "store_inquiry_store_send_limit", storeId: guest.storeId, threadId },
        "store inquiry per-store send limit reached",
      );
      throw new BusinessError(ERROR_CODES.RATE_LIMITED, "当前咨询消息较多，请稍后再试", 429);
    }
  }

  const content = input.kind === "TEXT" ? (input.content ?? "").trim() : null;
  if (input.kind === "TEXT" && !content) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "消息内容不能为空", 400);
  }

  let mediaId: string | null = null;
  let media: StoredGuestChatMessage["media"] = null;
  if (input.kind === "IMAGE") {
    const resolved = await resolveInquiryMediaForSend(threadId, guest.storeId, "GUEST", input.mediaId);
    mediaId = resolved.mediaId;
    media = resolved.snapshot;
  }

  const draft: Omit<StoredGuestChatMessage, "seq"> = {
    id: randomUUID(),
    storeId: guest.storeId,
    sessionId: threadId,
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
  const appended = await guestChatStore.appendMessage(draft, await appendOptions(meta));
  if (appended.status === "CLOSED" || appended.status === "STORE_MISMATCH") throw closedError();
  if (appended.status === "QUOTA") throw quotaExceededError();
  if (appended.status === "DUPLICATE") {
    if (appended.message.senderType !== "GUEST") {
      throw new BusinessError(ERROR_CODES.CONFLICT, "clientMsgId 已被占用，请重试", 409);
    }
    return toConsumerMessageDto(appended.message);
  }

  const message = appended.message;
  if (mediaId) {
    await guestChatStore.attachMedia(mediaId, threadId, message.id).catch((err) => {
      pinoLogger.warn({ err, mediaId, threadId }, "store inquiry media attach failed");
    });
  }
  const store = await storeRepo.findById(guest.storeId);
  emitInquiryMessage(message, meta, store?.name ?? "");
  void scheduleStoreInquiryPush({ threadId, storeId: guest.storeId, seq: message.seq }).catch(
    (err) => {
      pinoLogger.warn({ err, threadId }, "store inquiry push schedule failed (ignored)");
    },
  );
  pinoLogger.info(
    { event: "store_inquiry_message_sent", storeId: guest.storeId, threadId, messageId: message.id },
    "store inquiry message sent",
  );
  return toConsumerMessageDto(message, store?.name);
}

/** `POST /consumer/store-chat/media`：顾客上传本咨询图片 */
export async function uploadStoreInquiryMedia(
  stream: NodeJS.ReadableStream,
  contentType: string | undefined,
): Promise<StoreInquiryMediaUploadResult> {
  const guest = requireStoreInquiryContext();
  const meta = await activeInquiryMeta(guest.threadId, guest.storeId);
  const settings = await loadStoreConsumerSettings(guest.storeId);
  if (!settings.inquiryEnabled) throw disabledError();
  if (meta.closed) throw closedError();
  const parsed = await parseGuestChatMultipartStream(stream, contentType);
  if (parsed.sessionId && parsed.sessionId !== guest.threadId) {
    throw mediaInvalidError("图片不属于当前咨询");
  }
  return persistGuestChatUpload({
    storeId: guest.storeId,
    sessionId: guest.threadId,
    uploaderType: "GUEST",
    uploaderId: guest.guestId,
    file: parsed.file,
  });
}

/** `GET /consumer/store-chat/media/:id`：鉴权读取本线程图片 */
export async function readStoreInquiryMediaForGuest(
  mediaId: string,
): Promise<{ buffer: Buffer; mime: string }> {
  const guest = requireStoreInquiryContext();
  if (!UUID_RE.test(mediaId)) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  const media = await guestChatStore.getMedia(mediaId);
  if (!media || media.storeId !== guest.storeId || media.sessionId !== guest.threadId) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  const buffer = await readGuestChatMediaFile(media.objectKey);
  return { buffer, mime: media.mime };
}

// ============================== 员工端 ==============================

async function staffInquiryMeta(threadId: string, storeId: string): Promise<StoredGuestChatSessionMeta> {
  if (!UUID_RE.test(threadId)) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "咨询线程 ID 格式错误", 400);
  }
  const meta = await guestChatStore.getSessionMeta(threadId);
  if (!meta || meta.storeId !== storeId || meta.scope !== "STORE") {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "咨询会话不存在或已过期", 404);
  }
  return meta;
}

/** 员工端：咨询线程历史分页（仅本店线程） */
export async function listStoreInquiryMessagesForStaff(query: {
  threadId: string;
  beforeSeq?: number;
  limit: number;
}): Promise<StoreInquiryStaffMessagePage> {
  const staff = await requireGuestChatStaff();
  const meta = await staffInquiryMeta(query.threadId, staff.storeId);
  const [store, settings, page, timeline] = await Promise.all([
    storeRepo.findById(staff.storeId),
    loadStoreConsumerSettings(staff.storeId),
    guestChatStore.listMessagesPage(query.threadId, query.beforeSeq, query.limit),
    timelineMeta(),
  ]);
  const guestLabel = meta.guestLabel ?? "门店访客";
  const closed = meta.closed || !settings.inquiryEnabled;
  return {
    threadId: query.threadId,
    guestLabel,
    state: closed ? "CLOSED" : "ACTIVE",
    closed,
    closedAt: meta.closedAt,
    messages: page.messages.map((message) =>
      toStaffMessageDto(message, guestLabel, 0, store?.name ?? staff.senderStoreName),
    ),
    hasMore: page.hasMore,
    dayKey: timeline.dayKey,
    resetEpoch: timeline.resetEpoch,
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

/** 员工端：回复门店咨询（引用须同线程；幂等；双端广播） */
export async function sendStoreInquiryStaffMessage(
  input: StoreInquiryStaffSendInput,
): Promise<StaffGuestChatMessageDto> {
  const staff = await requireGuestChatStaff();
  const meta = await staffInquiryMeta(input.threadId, staff.storeId);
  const threadId = input.threadId;

  const existing = await guestChatStore.findMessageByClientMsgId(threadId, input.clientMsgId);
  if (existing) {
    if (existing.senderType !== "STAFF" || existing.senderEmployeeId !== staff.userId) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "clientMsgId 已被占用，请重试", 409);
    }
    return toStaffMessageDto(existing, meta.guestLabel ?? "门店访客", 0, staff.senderStoreName);
  }
  if (meta.closed) throw closedError();
  const settings = await loadStoreConsumerSettings(staff.storeId);
  if (!settings.inquiryEnabled) {
    throw disabledError("门店已暂关在线咨询，仅可查看历史消息");
  }

  const content = input.kind === "TEXT" ? (input.content ?? "").trim() : null;
  if (input.kind === "TEXT" && !content) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "消息内容不能为空", 400);
  }

  let replyToMessageId: string | null = null;
  let replyTo: StoredGuestChatReply | null = null;
  if (input.replyToMessageId) {
    if (!UUID_RE.test(input.replyToMessageId)) {
      throw new BusinessError(ERROR_CODES.GUEST_CHAT_INVALID_REPLY, "引用的消息不存在或不在本会话", 400);
    }
    const target = await guestChatStore.findMessageById(threadId, input.replyToMessageId);
    if (!target) {
      throw new BusinessError(ERROR_CODES.GUEST_CHAT_INVALID_REPLY, "引用的消息不存在或不在本会话", 400);
    }
    replyToMessageId = target.id;
    replyTo = buildReplySnapshot(target);
  }

  let mediaId: string | null = null;
  let media: StoredGuestChatMessage["media"] = null;
  if (input.kind === "IMAGE") {
    const resolved = await resolveInquiryMediaForSend(threadId, staff.storeId, "STAFF", input.mediaId);
    mediaId = resolved.mediaId;
    media = resolved.snapshot;
  }

  const draft: Omit<StoredGuestChatMessage, "seq"> = {
    id: randomUUID(),
    storeId: staff.storeId,
    sessionId: threadId,
    senderType: "STAFF",
    senderEmployeeId: staff.userId,
    senderName: staff.senderName,
    senderStoreName: staff.senderStoreName,
    senderRoles: staff.senderRoles,
    kind: input.kind,
    content,
    mediaId,
    media,
    replyToMessageId,
    replyTo,
    clientMsgId: input.clientMsgId,
    createdAt: new Date().toISOString(),
  };
  const appended = await guestChatStore.appendMessage(draft, await appendOptions(meta));
  if (appended.status === "CLOSED" || appended.status === "STORE_MISMATCH") throw closedError();
  if (appended.status === "QUOTA") {
    throw new BusinessError(ERROR_CODES.GUEST_CHAT_QUOTA_EXCEEDED, "今日回复消息数量已达上限", 429);
  }
  if (appended.status === "DUPLICATE") {
    if (appended.message.senderType !== "STAFF" || appended.message.senderEmployeeId !== staff.userId) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "clientMsgId 已被占用，请重试", 409);
    }
    return toStaffMessageDto(appended.message, meta.guestLabel ?? "门店访客", 0, staff.senderStoreName);
  }

  const message = appended.message;
  if (mediaId) {
    await guestChatStore.attachMedia(mediaId, threadId, message.id).catch((err) => {
      pinoLogger.warn({ err, mediaId, threadId }, "store inquiry staff media attach failed");
    });
  }
  emitInquiryMessage(message, meta, staff.senderStoreName);
  void resetStoreInquiryPushState(threadId).catch((err) => {
    pinoLogger.warn({ err, threadId }, "store inquiry push reset failed (ignored)");
  });
  return toStaffMessageDto(message, meta.guestLabel ?? "门店访客", 0, staff.senderStoreName);
}

/** 员工端：标记咨询线程已读 */
export async function markStoreInquiryRead(threadId: string): Promise<{ threadId: string; readAt: string }> {
  const staff = await requireGuestChatStaff();
  await staffInquiryMeta(threadId, staff.storeId);
  const readAt = await guestChatStore.markRead(staff.userId, threadId, new Date().toISOString());
  return { threadId, readAt };
}

/** 员工端：上传回复图片 */
export async function uploadStoreInquiryStaffMedia(
  stream: NodeJS.ReadableStream,
  contentType: string | undefined,
): Promise<StoreInquiryMediaUploadResult> {
  const staff = await requireGuestChatStaff();
  const parsed = await parseGuestChatMultipartStream(stream, contentType);
  const threadId = parsed.sessionId;
  if (!threadId) throw mediaInvalidError("缺少咨询线程 ID");
  const meta = await staffInquiryMeta(threadId, staff.storeId);
  if (meta.closed) throw closedError();
  const settings = await loadStoreConsumerSettings(staff.storeId);
  if (!settings.inquiryEnabled) {
    throw disabledError("门店已暂关在线咨询，无法继续上传图片");
  }
  return persistGuestChatUpload({
    storeId: staff.storeId,
    sessionId: threadId,
    uploaderType: "STAFF",
    uploaderId: staff.userId,
    file: parsed.file,
  });
}

/** 员工端：读取本店咨询图片 */
export async function readStoreInquiryMediaForStaff(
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
  const meta = await guestChatStore.getSessionMeta(media.sessionId);
  if (!meta || meta.scope !== "STORE" || meta.storeId !== staff.storeId) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  const buffer = await readGuestChatMediaFile(media.objectKey);
  return { buffer, mime: media.mime };
}