/**
 * 门店群业务：一个门店一个全员群（群 ID 即门店 ID），无需建群/拉人/成员表。
 * 规则（2026-12-21 更新：总部职能域可看全部门店群并发言）：
 * - 读：门店数据范围（resolveStoreScope）覆盖该门店即可；范围为空一律拒绝，不得退化成查全部；
 * - 写：本店在职员工且数据范围可写；或总部职能域（ROLE_DEFINITIONS.domain = HQ，可在数据范围内的任意门店群发言）；
 *   财务白名单时只能在白名单门店发言（范围由 resolveStoreScope 收口）；
 * - 群聊列表（GET /chat/groups）：门店员工只返回本店 1 条；总部返回数据范围内全部门店群（最新消息 + 未读）；
 * - 发送人姓名/角色取服务端身份并快照落库，不信任客户端传值；
 * - 新消息落库后向门店 Room 广播 STORE_CHAT_MESSAGE，在线员工毫秒级收到（对讲机体验）。
 */
import type { Readable } from "node:stream";
import {
  ERROR_CODES,
  SOCKET_EVENTS,
  type ListStoreChatMessagesQuery,
  type MarkStoreChatReadInput,
  type SendStoreChatImageInput,
  type SendStoreChatMessageInput,
  type StoreChatGroup,
  type StoreChatGroupQuery,
  type StoreChatGroupSummary,
  type StoreChatGroups,
  type StoreChatMessage,
  type StoreChatMessageList,
  type StoreChatUnread,
  type UploadStoreChatImageBinaryQuery,
} from "@restaurant/shared";
import { env } from "../../core/config/env.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { emitToStore } from "../../infra/socket/socket.gateway.js";
import { storeRepo } from "../store/store.repo.js";
import { resolveStoreScope } from "../store/store.scope.js";
import {
  canSendInStore,
  isHeadquartersAccount,
  isMemberOfStore,
  resolveStoreChatSender,
} from "./chat.auth.js";
import {
  decodeChatImageBase64,
  deleteChatImageByUrl,
  saveChatImageBuffer,
  saveChatImageStream,
  saveChatOriginalStream,
  signChatMediaUrl,
} from "./chat.media.js";
import { chatRepo } from "./chat.repo.js";
import type { StoreChatMessageRow } from "./chat.table.js";

/** 保留期下界：早于此刻的文字/图片消息不再返回，也会被定时任务清理（语音不落库） */
export function chatRetentionCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - env.STORE_CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}

function toDto(row: StoreChatMessageRow): StoreChatMessage {
  const isImage = row.kind === "IMAGE";
  const originalUrl = isImage ? signChatMediaUrl(row.originalUrl) : null;
  const originalStatus: "NONE" | "PENDING" | "READY" = !isImage
    ? "NONE"
    : originalUrl
      ? "READY"
      : row.originalStatus === "PENDING"
        ? "PENDING"
        : "NONE";
  return {
    id: row.id,
    storeId: row.storeId,
    senderId: row.senderId,
    senderName: row.senderName,
    senderRoles: row.senderRoles,
    kind: isImage ? "IMAGE" : "TEXT",
    content: row.content,
    imageUrl: isImage ? signChatMediaUrl(row.imageUrl) : null,
    imageWidth: isImage ? (row.imageWidth ?? null) : null,
    imageHeight: isImage ? (row.imageHeight ?? null) : null,
    originalUrl,
    originalStatus,
    clientMsgId: row.clientMsgId,
    createdAt: row.createdAt.toISOString(),
  };
}

/** 该登录者是否属于这家门店（挂门店或挂该门店的组织节点） */
// 权限口径统一在 chat.auth.ts，HTTP 与 Socket 语音共用

/**
 * 门店群信息（群名 = 门店名，头像由门店名派生）。
 * 不传 storeId：当前登录者所属门店（门店员工首页 Tab）；
 * 传 storeId：指定门店（总部从群聊列表进入 `/chat/[storeId]`），仍须在数据范围内。
 */
export async function getStoreGroup(query: StoreChatGroupQuery = {}): Promise<StoreChatGroup> {
  const ctx = getContext();
  const scope = await resolveStoreScope();
  const storeId = query.storeId ?? ctx.storeId;
  if (!storeId) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "总部账号未绑定门店，暂无门店群", 403);
  }
  if (!scope.storeIds.includes(storeId)) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "无权访问该门店", 403);
  }
  const store = await storeRepo.findById(storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
  const memberCount = await chatRepo.countActiveMembers(storeId, store.orgUnitId);
  return {
    storeId,
    storeName: store.name,
    memberCount,
    canSend: canSendInStore(ctx, store, scope),
  };
}

/**
 * 群聊列表（App 首页）：门店员工只有本店 1 条；总部职能域返回数据范围内全部门店群。
 * 每条带：成员数、未读数（我上次已读之后别人发的消息，无已读基线为 0）、最新一条消息摘要、能否发言；
 * totalUnread = 各群未读合计（首页 Tab 角标）。排序：有消息的按最新消息时间倒序，空群按门店名排后面。
 */
export async function listStoreChatGroups(): Promise<StoreChatGroups> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const scope = await resolveStoreScope();
  if (scope.storeIds.length === 0) return { items: [], totalUnread: 0 };

  const cutoff = chatRetentionCutoff();
  const stores = await storeRepo.listByIds([...scope.storeIds]);
  const storeIds = stores.map((store) => store.id);
  const [latestByStore, unreadByStore, memberCountByStore] = await Promise.all([
    chatRepo.listLatestByStore(storeIds, cutoff),
    chatRepo.countUnreadByStore(ctx.userId, storeIds, cutoff),
    chatRepo.countActiveMembersByStore(stores),
  ]);

  const items: StoreChatGroupSummary[] = stores.map((store) => {
    const latest = latestByStore.get(store.id);
    return {
      storeId: store.id,
      storeName: store.name,
      memberCount: memberCountByStore.get(store.id) ?? 0,
      canSend: canSendInStore(ctx, store, scope),
      unreadCount: unreadByStore.get(store.id) ?? 0,
      lastMessage: latest
        ? {
            id: latest.id,
            senderName: latest.senderName,
            senderRoles: latest.senderRoles,
            content: latest.content,
            createdAt: latest.createdAt.toISOString(),
          }
        : null,
    };
  });

  items.sort((a, b) => {
    const at = a.lastMessage ? Date.parse(a.lastMessage.createdAt) : null;
    const bt = b.lastMessage ? Date.parse(b.lastMessage.createdAt) : null;
    if (at !== null && bt !== null && at !== bt) return bt - at;
    if (at !== null && bt === null) return -1;
    if (at === null && bt !== null) return 1;
    return a.storeName.localeCompare(b.storeName, "zh-Hans-CN");
  });

  const totalUnread = items.reduce((sum, item) => sum + item.unreadCount, 0);
  return { items, totalUnread };
}

/**
 * 当前登录者所在门店群的未读数（App 首页 Tab 角标用）。
 *
 * 三种「没有未读可报」的情况统一返回 unreadCount=0，而不是抛 403：
 * - 未绑门店（总部/财务账号）：没有门店群，storeId 返回 null；
 * - 数据范围不含本店：同上，不把权限问题甩成角标接口报错（真正读消息时 list 会 403）；
 * - 从没打开过门店群（没有已读基线）：不把历史消息全算成未读吓人，首次打开即建立基线。
 */
export async function getStoreUnread(): Promise<StoreChatUnread> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const storeId = ctx.storeId;
  if (!storeId) return { storeId: null, unreadCount: 0 };

  const scope = await resolveStoreScope();
  if (!scope.storeIds.includes(storeId)) return { storeId: null, unreadCount: 0 };

  const lastReadAt = await chatRepo.getLastReadAt(storeId, ctx.userId);
  if (!lastReadAt) return { storeId, unreadCount: 0 };
  const unreadCount = await chatRepo.countUnreadSince(
    storeId,
    ctx.userId,
    lastReadAt,
    chatRetentionCutoff(),
  );
  return { storeId, unreadCount };
}

/**
 * 标记本店群已读到此刻（打开群聊、或停在群聊里收到新消息时调用）。
 * 时间取服务端 now：客户端时钟不可信，且「读到此刻」本来就该按服务端时间算。
 */
export async function markStoreChatRead(input: MarkStoreChatReadInput): Promise<StoreChatUnread> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const scope = await resolveStoreScope();
  if (!scope.storeIds.includes(input.storeId)) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "无权访问该门店", 403);
  }
  const store = await storeRepo.findById(input.storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
  if (!isMemberOfStore(ctx, store) && !isHeadquartersAccount(ctx)) {
    throw new BusinessError(
      ERROR_CODES.FORBIDDEN,
      "只有本店在职员工或总部账号可以标记门店群已读",
      403,
    );
  }
  await chatRepo.markRead(input.storeId, ctx.userId, new Date());
  return { storeId: input.storeId, unreadCount: 0 };
}

/** 拉取门店群最近消息（返回按时间正序，便于聊天界面直接渲染） */
export async function listStoreChatMessages(
  query: ListStoreChatMessagesQuery,
): Promise<StoreChatMessageList> {
  const scope = await resolveStoreScope();
  if (!scope.storeIds.includes(query.storeId)) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "无权访问该门店", 403);
  }
  const store = await storeRepo.findById(query.storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);

  const before = query.before ? new Date(query.before) : undefined;
  const rows = await chatRepo.listLatest(
    query.storeId,
    query.limit + 1,
    before,
    chatRetentionCutoff(),
  );
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  return { messages: page.reverse().map(toDto), hasMore };
}

/** 向门店群发一条文字消息：幂等写入 + 广播给同店在线员工 */
export async function sendStoreChatMessage(
  input: SendStoreChatMessageInput,
): Promise<StoreChatMessage> {
  const sender = await resolveStoreChatSender(input.storeId);

  const { row, inserted } = await chatRepo.insertIdempotent({
    storeId: input.storeId,
    senderId: sender.userId,
    senderName: sender.senderName,
    senderRoles: sender.senderRoles,
    kind: "TEXT",
    content: input.content,
    clientMsgId: input.clientMsgId,
  });
  const dto = toDto(row);
  // 幂等重试（inserted=false）不再重复广播，避免在线成员看到重复气泡
  if (inserted) emitToStore(input.storeId, SOCKET_EVENTS.STORE_CHAT_MESSAGE, dto);
  return dto;
}

/**
 * 向门店群发一张拍照图片：
 * 1. 与文字消息同一套发言鉴权；
 * 2. 同 clientMsgId 重试先查已有行，直接返回旧消息，不重复写文件；
 * 3. 校验 JPEG 魔数后写入本地临时目录，DB 只存相对 URL 与宽高；
 * 4. 落库失败/并发幂等冲突时删除刚写入的文件，避免孤儿文件。
 */
async function persistChatImageMessage(
  sender: { userId: string; senderName: string; senderRoles: string[] },
  meta: {
    storeId: string;
    clientMsgId: string;
    width: number;
    height: number;
    hasOriginal?: boolean;
  },
  saved: { url: string },
): Promise<StoreChatMessage> {
  try {
    const { row, inserted } = await chatRepo.insertIdempotent({
      storeId: meta.storeId,
      senderId: sender.userId,
      senderName: sender.senderName,
      senderRoles: sender.senderRoles,
      kind: "IMAGE",
      content: "[图片]",
      imageUrl: saved.url,
      imageWidth: meta.width,
      imageHeight: meta.height,
      originalStatus: meta.hasOriginal ? "PENDING" : "NONE",
      clientMsgId: meta.clientMsgId,
    });
    if (!inserted) {
      // 并发重试：另一请求已先落库，当前文件是重复的，删掉并返回已有消息
      await deleteChatImageByUrl(saved.url).catch(() => undefined);
      return toDto(row);
    }
    const dto = toDto(row);
    emitToStore(meta.storeId, SOCKET_EVENTS.STORE_CHAT_MESSAGE, dto);
    return dto;
  } catch (err) {
    await deleteChatImageByUrl(saved.url).catch(() => undefined);
    throw err;
  }
}

export async function sendStoreChatImage(
  input: SendStoreChatImageInput,
): Promise<StoreChatMessage> {
  const sender = await resolveStoreChatSender(input.storeId);
  const existing = await chatRepo.findByClientMsgId(
    input.storeId,
    sender.userId,
    input.clientMsgId,
  );
  if (existing) return toDto(existing);

  const buffer = decodeChatImageBase64(input.imageBase64);
  const saved = await saveChatImageBuffer(buffer);
  return persistChatImageMessage(sender, input, saved);
}

/** 过渡协议：压缩图以原始二进制流上传（query 传元数据），避免 Base64 膨胀与整包内存驻留 */
export async function sendStoreChatImageBinary(
  query: UploadStoreChatImageBinaryQuery,
  stream: Readable,
): Promise<StoreChatMessage> {
  const sender = await resolveStoreChatSender(query.storeId);
  const existing = await chatRepo.findByClientMsgId(query.storeId, sender.userId, query.clientMsgId);
  if (existing) {
    stream.resume();
    return toDto(existing);
  }
  const saved = await saveChatImageStream(stream);
  return persistChatImageMessage(sender, query, saved);
}

/**
 * 补传图片原图（供长按保存到手机相册时保存原图，聊天流仍只展示 imageUrl 压缩图）：
 * - 只允许原消息发送人补传（一次写入，幂等：已有原图直接返回旧消息，不重复写文件）；
 * - 校验 JPEG/PNG/WebP 魔数与大小后写本地目录 `<uuid>-orig.<ext>`；
 * - 成功后广播 STORE_CHAT_IMAGE_ORIGINAL（静默补 originalUrl，不算新消息/不触发未读）；
 * - 原图上传失败不影响已发送的压缩图消息，客户端保存相册自动回退到压缩图。
 */
export async function uploadStoreChatImageOriginal(
  messageId: string,
  stream: Readable,
): Promise<StoreChatMessage> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);

  const row = await chatRepo.findById(messageId);
  if (!row || row.kind !== "IMAGE" || row.createdAt < chatRetentionCutoff()) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片消息不存在或已过期", 404);
  }
  if (row.senderId !== ctx.userId) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "只能补充自己发送的图片原图", 403);
  }
  // 发送人身份之外再校验「当前仍可在该门店群发言」（调店/停用/只读后旧令牌不可继续写旧群）
  await resolveStoreChatSender(row.storeId);
  if (row.originalUrl) {
    stream.resume();
    return toDto(row);
  }

  const saved = await saveChatOriginalStream(stream);
  let updated: StoreChatMessageRow | null;
  try {
    updated = await chatRepo.setOriginalUrl(row.id, saved.url);
  } catch (err) {
    await deleteChatImageByUrl(saved.url).catch(() => undefined);
    throw err;
  }
  if (!updated) {
    await deleteChatImageByUrl(saved.url).catch(() => undefined);
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片消息不存在或已过期", 404);
  }
  if (updated.originalUrl !== saved.url) {
    // 并发/重复上传：已有原图，删除本次多写的文件并返回已有消息
    await deleteChatImageByUrl(saved.url).catch(() => undefined);
    return toDto(updated);
  }
  const dto = toDto(updated);
  emitToStore(row.storeId, SOCKET_EVENTS.STORE_CHAT_IMAGE_ORIGINAL, {
    storeId: row.storeId,
    messageId: row.id,
    originalUrl: dto.originalUrl,
  });
  return dto;
}
