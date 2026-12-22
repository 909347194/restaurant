/**
 * 顾客接待聊天进程内存储（2026-12-22 最新口径：不落库，仅驻留 API 进程内存）。
 *
 * 五类 Map：
 * - messagesBySession：sessionId → 消息数组（按 createdAt, id 正序；清台后保留只读直到每日清空/重启）
 * - sessionMeta：sessionId → { storeId, closed, closedAt, status }
 * - clientMsgIndex：`${sessionId}:${clientMsgId}` → messageId（同日幂等）
 * - messageById：messageId → { sessionId, message }（引用校验 / 幂等回查）
 * - mediaById：mediaId → 当天图片元数据（文件本体在临时目录，随每日清空删除）
 * - readByEmployee：`${employeeId}:${sessionId}` → 已读水位（readAt + 会话内消息序号 seq；只前进不倒退）
 *
 * 所有方法同步执行：单实例 Node 事件循环内天然串行，关闭标记与 append 之间不插入 await。
 */
import type { GuestChatKind, GuestChatMediaMime, GuestChatSenderType } from "@restaurant/shared";

export interface GuestChatMediaSnapshot {
  id: string;
  mime: GuestChatMediaMime;
  width: number | null;
  height: number | null;
}

export interface StoredGuestChatMedia extends GuestChatMediaSnapshot {
  storeId: string;
  sessionId: string;
  uploaderType: "GUEST" | "STAFF";
  uploaderId: string;
  /** 相对 guestChatUploadDir 的路径，如 `2026-12-22/<uuid>.jpg` */
  objectKey: string;
  size: number;
  createdAt: string;
}

export interface StoredGuestChatReply {
  id: string;
  senderType: GuestChatSenderType;
  senderName: string | null;
  kind: GuestChatKind;
  content: string | null;
  mediaId: string | null;
  media: GuestChatMediaSnapshot | null;
}

export interface StoredGuestChatMessage {
  id: string;
  storeId: string;
  sessionId: string;
  senderType: GuestChatSenderType;
  senderEmployeeId: string | null;
  senderName: string | null;
  senderRoles: string[];
  kind: GuestChatKind;
  content: string | null;
  mediaId: string | null;
  media: GuestChatMediaSnapshot | null;
  replyToMessageId: string | null;
  replyTo: StoredGuestChatReply | null;
  clientMsgId: string;
  createdAt: string;
}

export interface StoredGuestChatSessionMeta {
  storeId: string;
  closed: boolean;
  closedAt: string | null;
  status: string | null;
}

export interface GuestChatStoreCounts {
  sessionCount: number;
  messageCount: number;
  mediaCount: number;
  readStateCount: number;
}

function clientMsgKey(sessionId: string, clientMsgId: string): string {
  return `${sessionId}:${clientMsgId}`;
}

function readKey(employeeId: string, sessionId: string): string {
  return `${employeeId}:${sessionId}`;
}

const messagesBySession = new Map<string, StoredGuestChatMessage[]>();
const sessionMeta = new Map<string, StoredGuestChatSessionMeta>();
const clientMsgIndex = new Map<string, string>();
const messageById = new Map<string, { sessionId: string; message: StoredGuestChatMessage }>();
const mediaById = new Map<string, StoredGuestChatMedia>();
/** 员工已读水位：{ readAt 对外回显, seq 会话内单调序号（避免同毫秒消息误判已读） } */
const readByEmployee = new Map<string, { readAt: string; seq: number }>();
/** 消息单调序号：单进程同步递增，不受系统时钟回拨/毫秒精度影响 */
const sessionSeq = new Map<string, number>();
const seqByMessageId = new Map<string, number>();
let seqCounter = 0;

export const guestChatStore = {
  /** 幂等查找：同会话同 clientMsgId 直接返回原消息（即使会话刚关闭） */
  findMessageByClientMsgId(
    sessionId: string,
    clientMsgId: string,
  ): StoredGuestChatMessage | null {
    const messageId = clientMsgIndex.get(clientMsgKey(sessionId, clientMsgId));
    if (!messageId) return null;
    const entry = messageById.get(messageId);
    if (!entry || entry.sessionId !== sessionId) return null;
    return entry.message;
  },

  findMessageById(sessionId: string, messageId: string): StoredGuestChatMessage | null {
    const entry = messageById.get(messageId);
    if (!entry || entry.sessionId !== sessionId) return null;
    return entry.message;
  },

  listMessages(sessionId: string): StoredGuestChatMessage[] {
    const list = messagesBySession.get(sessionId) ?? [];
    return [...list].sort(
      (a, b) =>
        Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id),
    );
  },

  /** 同步追加：写入消息、幂等索引与线程元信息（若线程已关闭则拒绝，防止关台后继续写入） */
  appendMessage(message: StoredGuestChatMessage): boolean {
    const meta = sessionMeta.get(message.sessionId);
    if (meta?.closed) return false;
    if (meta && meta.storeId !== message.storeId) return false;
    if (!meta) {
      sessionMeta.set(message.sessionId, {
        storeId: message.storeId,
        closed: false,
        closedAt: null,
        status: null,
      });
    }
    const list = messagesBySession.get(message.sessionId) ?? [];
    list.push(message);
    messagesBySession.set(message.sessionId, list);
    messageById.set(message.id, { sessionId: message.sessionId, message });
    clientMsgIndex.set(clientMsgKey(message.sessionId, message.clientMsgId), message.id);
    seqCounter += 1;
    sessionSeq.set(message.sessionId, seqCounter);
    seqByMessageId.set(message.id, seqCounter);
    return true;
  },

  getMessageSeq(messageId: string): number | null {
    return seqByMessageId.get(messageId) ?? null;
  },

  getSessionMeta(sessionId: string): StoredGuestChatSessionMeta | null {
    return sessionMeta.get(sessionId) ?? null;
  },

  isSessionClosed(sessionId: string): boolean {
    return sessionMeta.get(sessionId)?.closed === true;
  },

  /** 关闭会话：只写内存关闭标记（不删消息，员工仍可只读），供关台/清台/幽灵释放调用 */
  markSessionClosed(
    sessionId: string,
    storeId: string,
    status: "CLOSED" | "ABANDONED",
    closedAt: string,
  ): StoredGuestChatSessionMeta {
    const existing = sessionMeta.get(sessionId);
    const next: StoredGuestChatSessionMeta = {
      storeId: existing?.storeId ?? storeId,
      closed: true,
      closedAt: existing?.closedAt ?? closedAt,
      status: existing?.status ?? status,
    };
    sessionMeta.set(sessionId, next);
    return next;
  },

  /** 某门店当前有消息的线程 sessionId 列表（活跃过滤与排序由 service 结合 DB 状态完成） */
  listSessionIdsByStore(storeId: string): string[] {
    const ids: string[] = [];
    for (const [sessionId, meta] of sessionMeta) {
      if (meta.storeId !== storeId) continue;
      if ((messagesBySession.get(sessionId)?.length ?? 0) === 0) continue;
      ids.push(sessionId);
    }
    return ids;
  },

  saveMedia(media: StoredGuestChatMedia): void {
    mediaById.set(media.id, media);
  },

  getMedia(mediaId: string): StoredGuestChatMedia | null {
    return mediaById.get(mediaId) ?? null;
  },

  /** 员工已读水位：只前进不倒退（按消息序号而非毫秒时间，返回生效后的 readAt） */
  markRead(employeeId: string, sessionId: string, at: string): string {
    const key = readKey(employeeId, sessionId);
    const seq = sessionSeq.get(sessionId) ?? 0;
    const current = readByEmployee.get(key);
    if (current && current.seq >= seq) return current.readAt;
    readByEmployee.set(key, { readAt: at, seq });
    return at;
  },

  getReadState(employeeId: string, sessionId: string): { readAt: string; seq: number } | null {
    return readByEmployee.get(readKey(employeeId, sessionId)) ?? null;
  },

  counts(): GuestChatStoreCounts {
    let messageCount = 0;
    for (const list of messagesBySession.values()) messageCount += list.length;
    return {
      sessionCount: sessionMeta.size,
      messageCount,
      mediaCount: mediaById.size,
      readStateCount: readByEmployee.size,
    };
  },

  /** 每日 02:00 / 测试：清空全部顾客聊天内存态（不影响员工群与任何 DB 数据） */
  resetAll(): GuestChatStoreCounts {
    const removed = this.counts();
    messagesBySession.clear();
    sessionMeta.clear();
    clientMsgIndex.clear();
    messageById.clear();
    mediaById.clear();
    readByEmployee.clear();
    sessionSeq.clear();
    seqByMessageId.clear();
    seqCounter = 0;
    return removed;
  },
};