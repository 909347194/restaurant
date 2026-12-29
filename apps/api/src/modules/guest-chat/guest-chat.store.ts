/**
 * 顾客接待聊天 Redis 仓储（不落 PostgreSQL 业务表；Redis 为强依赖）。
 *
 * 键空间（统一前缀 gc:）：
 * - gc:meta:epoch                       全局清空纪元（INCR）
 * - gc:meta:stores                      有聊天线程的门店集合
 * - gc:store:{storeId}:sessions         ZSET member=sessionId score=lastAtMs
 * - gc:session:{sessionId}:meta         HASH storeId/closed/closedAt/status/seq/last*
 * - gc:session:{sessionId}:msgs         ZSET member=messageId score=seq
 * - gc:session:{sessionId}:guest-msgs   ZSET 仅顾客消息（未读 = 总数 - 已读 seq 以内条数）
 * - gc:session:{sessionId}:client:{id}  幂等索引 → messageId
 * - gc:session:{sessionId}:read         HASH employeeId → `${seq}|${readAt}`
 * - gc:session:{sessionId}:quota:{day}  HASH messageCount/mediaCount/mediaBytes
 * - gc:store:{storeId}:quota:{day}      HASH mediaCount/mediaBytes
 * - gc:msg:{messageId}                  STRING 消息 JSON（含 seq，TTL 48h）
 * - gc:media:{mediaId}                  STRING 媒体元数据 JSON（TTL 48h，PENDING 由上层降为 30m）
 * - gc:lock:sweep                       sweep 互斥锁
 *
 * 关键写入（追加/幂等/关闭检查/配额）走 Lua 原子执行，避免并发重试重复追加或关台后写入。
 */
import { Redis } from "ioredis";
import {
  ERROR_CODES,
  GUEST_CHAT_REDIS_TTL_SECONDS,
  STORE_INQUIRY_REDIS_TTL_SECONDS,
  type GuestChatKind,
  type GuestChatScope,
  type GuestChatMediaMime,
  type GuestChatSenderType,
} from "@restaurant/shared";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { getGuestChatRedis } from "../../infra/cache/redis.client.js";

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
  /** 相对 guestChatUploadDir 的路径，如 `<storeId>/<sessionId>/<uuid>.jpg` */
  objectKey: string;
  size: number;
  status?: "PENDING" | "ATTACHED";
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
  /** 员工所属门店名称快照（展示用；顾客/系统消息为 null，旧消息读取时补 null） */
  senderStoreName: string | null;
  senderRoles: string[];
  kind: GuestChatKind;
  content: string | null;
  mediaId: string | null;
  media: GuestChatMediaSnapshot | null;
  replyToMessageId: string | null;
  replyTo: StoredGuestChatReply | null;
  clientMsgId: string;
  /** 会话内单调序号（由 Redis Lua HINCRBY 分配） */
  seq: number;
  createdAt: string;
}

export interface StoredGuestChatSessionMeta {
  storeId: string;
  /** 线程作用域：TABLE=扫码桌台（默认）；STORE=门店咨询 */
  scope: GuestChatScope;
  /** 门店咨询员工端访客标签（如“访客 3F2A”）；桌聊为 null */
  guestLabel: string | null;
  closed: boolean;
  closedAt: string | null;
  status: string | null;
  seq: number;
  lastKind: GuestChatKind | null;
  lastPreview: string | null;
  lastSenderType: GuestChatSenderType | null;
  lastAt: string | null;
  lastAtMs: number | null;
}

export interface GuestChatStoreCounts {
  sessionCount: number;
  messageCount: number;
  mediaCount: number;
  readStateCount: number;
}

export type AppendGuestChatResult =
  | { status: "OK" | "DUPLICATE"; message: StoredGuestChatMessage }
  | { status: "CLOSED" }
  | { status: "QUOTA" }
  | { status: "STORE_MISMATCH" };

const PREFIX = "gc:";
const TTL_SECONDS = GUEST_CHAT_REDIS_TTL_SECONDS;
const EPOCH_KEY = `${PREFIX}meta:epoch`;
const STORES_KEY = `${PREFIX}meta:stores`;
const PENDING_MEDIA_KEY = `${PREFIX}meta:pending-media`;
const SWEEP_LOCK_KEY = `${PREFIX}lock:sweep`;

export interface GuestChatMediaQuotaLimits {
  sessionCount: number;
  sessionBytes: number;
  storeCount: number;
  storeBytes: number;
}

export type ReserveMediaQuotaResult =
  | { status: "OK" }
  | { status: "SESSION_COUNT" | "SESSION_BYTES" | "STORE_COUNT" | "STORE_BYTES" };

function metaKey(sessionId: string): string {
  return `${PREFIX}session:${sessionId}:meta`;
}
function msgsKey(sessionId: string): string {
  return `${PREFIX}session:${sessionId}:msgs`;
}
function guestMsgsKey(sessionId: string): string {
  return `${PREFIX}session:${sessionId}:guest-msgs`;
}
function clientKey(sessionId: string, clientMsgId: string): string {
  return `${PREFIX}session:${sessionId}:client:${clientMsgId}`;
}
function readKey(sessionId: string): string {
  return `${PREFIX}session:${sessionId}:read`;
}
function mediaSetKey(sessionId: string): string {
  return `${PREFIX}session:${sessionId}:media`;
}
function sessionQuotaKey(sessionId: string, dayKey: string): string {
  return `${PREFIX}session:${sessionId}:quota:${dayKey}`;
}
function storeSessionsKey(storeId: string): string {
  return `${PREFIX}store:${storeId}:sessions`;
}
function storeQuotaKey(storeId: string, dayKey: string): string {
  return `${PREFIX}store:${storeId}:quota:${dayKey}`;
}
function msgKey(messageId: string): string {
  return `${PREFIX}msg:${messageId}`;
}
function mediaKey(mediaId: string): string {
  return `${PREFIX}media:${mediaId}`;
}

function unavailableError(): BusinessError {
  return new BusinessError(
    ERROR_CODES.GUEST_CHAT_UNAVAILABLE,
    "顾客聊天服务暂不可用，请稍后重试",
    503,
  );
}

async function withRedis<T>(fn: (redis: Redis) => Promise<T>): Promise<T> {
  try {
    const redis = await getGuestChatRedis();
    return await fn(redis);
  } catch (err) {
    if (err instanceof BusinessError) throw err;
    pinoLogger.error({ err }, "guest chat redis operation failed");
    throw unavailableError();
  }
}

function parseMessage(raw: string | null | undefined): StoredGuestChatMessage | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredGuestChatMessage;
    if (!parsed || typeof parsed.id !== "string") return null;
    if (typeof parsed.seq !== "number") return null;
    // Redis Lua cjson 会把空数组编码为 {}；读取时归一化为数组，保证 DTO 契约稳定
    if (!Array.isArray(parsed.senderRoles)) parsed.senderRoles = [];
    if (typeof parsed.senderStoreName !== "string") parsed.senderStoreName = null;
    return parsed;
  } catch {
    return null;
  }
}

/** 原子追加：幂等优先 → 关闭检查 → 会话日条数配额 → HINCRBY seq → 写消息/索引/摘要/门店 ZSET */
const APPEND_SCRIPT = `
local existing = redis.call('GET', KEYS[5])
if existing then
  return {'DUPLICATE', existing}
end
if redis.call('HGET', KEYS[1], 'closed') == '1' then
  return {'CLOSED'}
end
local metaStore = redis.call('HGET', KEYS[1], 'storeId')
if metaStore and metaStore ~= ARGV[3] then
  return {'STORE_MISMATCH'}
end
local limit = tonumber(ARGV[4])
if limit > 0 then
  local count = tonumber(redis.call('HGET', KEYS[8], 'messageCount') or '0')
  if count >= limit then
    return {'QUOTA'}
  end
end
local seq = redis.call('HINCRBY', KEYS[1], 'seq', 1)
local msg = cjson.decode(ARGV[2])
msg.seq = seq
local encoded = cjson.encode(msg)
redis.call('SET', KEYS[4], encoded, 'EX', ARGV[10])
redis.call('ZADD', KEYS[2], seq, ARGV[1])
if ARGV[12] == '1' then
  redis.call('ZADD', KEYS[3], seq, ARGV[1])
  redis.call('EXPIRE', KEYS[3], ARGV[10])
end
redis.call('SET', KEYS[5], ARGV[1], 'EX', ARGV[10])
redis.call('HSET', KEYS[1],
  'storeId', ARGV[3],
  'scope', ARGV[14],
  'guestLabel', ARGV[15],
  'closed', '0',
  'lastKind', ARGV[5],
  'lastPreview', ARGV[6],
  'lastSenderType', ARGV[7],
  'lastAt', ARGV[8],
  'lastAtMs', ARGV[9]
)
redis.call('EXPIRE', KEYS[1], ARGV[10])
redis.call('EXPIRE', KEYS[2], ARGV[10])
redis.call('EXPIRE', KEYS[5], ARGV[10])
redis.call('ZADD', KEYS[6], ARGV[9], ARGV[13])
redis.call('SADD', KEYS[7], ARGV[3])
redis.call('HINCRBY', KEYS[8], 'messageCount', 1)
redis.call('EXPIRE', KEYS[8], ARGV[10])
return {'OK', tostring(seq), encoded}
`;

const MARK_CLOSED_SCRIPT = `
if redis.call('HGET', KEYS[1], 'storeId') == ARGV[1] and redis.call('HGET', KEYS[1], 'closed') == '1' then
  return 0
end
local existingStore = redis.call('HGET', KEYS[1], 'storeId')
redis.call('HSET', KEYS[1],
  'storeId', existingStore or ARGV[1],
  'closed', '1',
  'closedAt', ARGV[2],
  'status', ARGV[3]
)
redis.call('EXPIRE', KEYS[1], ARGV[4])
return 1
`;

/** 员工已读水位：只前进不倒退，value = `${seq}|${readAt}` */
const MARK_READ_SCRIPT = `
local currentSeq = tonumber(redis.call('HGET', KEYS[1], 'seq') or '0')
local cur = redis.call('HGET', KEYS[2], ARGV[1])
if cur then
  local sep = string.find(cur, '|', 1, true)
  if sep then
    local curSeq = tonumber(string.sub(cur, 1, sep - 1))
    local curAt = string.sub(cur, sep + 1)
    if curSeq and curSeq >= currentSeq then
      return {tostring(curSeq), curAt}
    end
  end
end
local at = ARGV[2]
redis.call('HSET', KEYS[2], ARGV[1], tostring(currentSeq) .. '|' .. at)
redis.call('EXPIRE', KEYS[2], ARGV[3])
redis.call('EXPIRE', KEYS[1], ARGV[3])
return {tostring(currentSeq), at}
`;

/** 比较并删除 sweep 锁，避免锁过期后误删别人的锁 */
const RELEASE_LOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/** 原子预占媒体配额：会话日张数/字节 + 门店日张数/字节；超限不写入任何计数 */
const RESERVE_MEDIA_QUOTA_SCRIPT = `
local sc = tonumber(redis.call('HGET', KEYS[1], 'mediaCount') or '0')
local sb = tonumber(redis.call('HGET', KEYS[1], 'mediaBytes') or '0')
local oc = tonumber(redis.call('HGET', KEYS[2], 'mediaCount') or '0')
local ob = tonumber(redis.call('HGET', KEYS[2], 'mediaBytes') or '0')
local size = tonumber(ARGV[1])
local sessionLimit = tonumber(ARGV[2])
local sessionBytes = tonumber(ARGV[3])
local storeLimit = tonumber(ARGV[4])
local storeBytes = tonumber(ARGV[5])
if sessionLimit > 0 and sc + 1 > sessionLimit then return {'SESSION_COUNT'} end
if sessionBytes > 0 and sb + size > sessionBytes then return {'SESSION_BYTES'} end
if storeLimit > 0 and oc + 1 > storeLimit then return {'STORE_COUNT'} end
if storeBytes > 0 and ob + size > storeBytes then return {'STORE_BYTES'} end
redis.call('HINCRBY', KEYS[1], 'mediaCount', 1)
redis.call('HINCRBY', KEYS[1], 'mediaBytes', size)
redis.call('EXPIRE', KEYS[1], ARGV[6])
redis.call('HINCRBY', KEYS[2], 'mediaCount', 1)
redis.call('HINCRBY', KEYS[2], 'mediaBytes', size)
redis.call('EXPIRE', KEYS[2], ARGV[6])
return {'OK'}
`;

/** 上传/保存失败时回滚预占配额（不低于 0） */
const RELEASE_MEDIA_QUOTA_SCRIPT = `
local size = tonumber(ARGV[1])
local sc = tonumber(redis.call('HGET', KEYS[1], 'mediaCount') or '0')
if sc > 0 then redis.call('HINCRBY', KEYS[1], 'mediaCount', -1) end
local sb = tonumber(redis.call('HGET', KEYS[1], 'mediaBytes') or '0')
if sb > 0 then
  local nextBytes = sb - size
  if nextBytes < 0 then nextBytes = 0 end
  redis.call('HSET', KEYS[1], 'mediaBytes', nextBytes)
end
local oc = tonumber(redis.call('HGET', KEYS[2], 'mediaCount') or '0')
if oc > 0 then redis.call('HINCRBY', KEYS[2], 'mediaCount', -1) end
local ob = tonumber(redis.call('HGET', KEYS[2], 'mediaBytes') or '0')
if ob > 0 then
  local nextBytes = ob - size
  if nextBytes < 0 then nextBytes = 0 end
  redis.call('HSET', KEYS[2], 'mediaBytes', nextBytes)
end
return 1
`;

async function fetchMessagesByIds(redis: Redis, ids: string[]): Promise<StoredGuestChatMessage[]> {
  if (ids.length === 0) return [];
  const raws = await redis.mget(ids.map((id) => msgKey(id)));
  const messages: StoredGuestChatMessage[] = [];
  for (const raw of raws) {
    const message = parseMessage(raw);
    if (message) messages.push(message);
  }
  return messages;
}

async function touchSession(redis: Redis, sessionId: string): Promise<void> {
  try {
    // 门店咨询线程跨天保留 30 天；桌台聊天仍沿用 48 小时兜底 TTL
    const scope = await redis.hget(metaKey(sessionId), "scope");
    const ttl = scope === "STORE" ? STORE_INQUIRY_REDIS_TTL_SECONDS : TTL_SECONDS;
    const pipeline = redis.pipeline();
    pipeline.expire(metaKey(sessionId), ttl);
    pipeline.expire(msgsKey(sessionId), ttl);
    pipeline.expire(guestMsgsKey(sessionId), ttl);
    pipeline.expire(readKey(sessionId), ttl);
    pipeline.expire(mediaSetKey(sessionId), ttl);
    await pipeline.exec();
  } catch {
    // 滑动 TTL 失败不影响本次读取
  }
}

async function scanKeys(redis: Redis, pattern: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor = "0";
  do {
    const [next, batch] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 500);
    cursor = next;
    keys.push(...batch);
  } while (cursor !== "0");
  return keys;
}

function parseSessionMeta(raw: Record<string, string>): StoredGuestChatSessionMeta | null {
  if (!raw || Object.keys(raw).length === 0 || !raw.storeId) return null;
  const seq = Number(raw.seq ?? "0");
  const lastAtMs = raw.lastAtMs ? Number(raw.lastAtMs) : null;
  return {
    storeId: raw.storeId,
    scope: raw.scope === "STORE" ? "STORE" : "TABLE",
    guestLabel: raw.guestLabel || null,
    closed: raw.closed === "1",
    closedAt: raw.closedAt ?? null,
    status: raw.status ?? null,
    seq: Number.isFinite(seq) ? seq : 0,
    lastKind: (raw.lastKind as GuestChatKind | undefined) ?? null,
    lastPreview: raw.lastPreview ?? null,
    lastSenderType: (raw.lastSenderType as GuestChatSenderType | undefined) ?? null,
    lastAt: raw.lastAt ?? null,
    lastAtMs: lastAtMs !== null && Number.isFinite(lastAtMs) ? lastAtMs : null,
  };
}

export const guestChatStore = {
  /** 当前清空纪元 */
  async getResetEpoch(): Promise<number> {
    return withRedis(async (redis) => {
      const raw = await redis.get(EPOCH_KEY);
      const value = raw ? Number(raw) : 0;
      return Number.isFinite(value) ? value : 0;
    });
  },

  async incrementResetEpoch(): Promise<number> {
    return withRedis(async (redis) => redis.incr(EPOCH_KEY));
  },

  async findMessageByClientMsgId(
    sessionId: string,
    clientMsgId: string,
  ): Promise<StoredGuestChatMessage | null> {
    return withRedis(async (redis) => {
      const messageId = await redis.get(clientKey(sessionId, clientMsgId));
      if (!messageId) return null;
      const raw = await redis.get(msgKey(messageId));
      const message = parseMessage(raw);
      if (!message || message.sessionId !== sessionId) return null;
      return message;
    });
  },

  async findMessageById(sessionId: string, messageId: string): Promise<StoredGuestChatMessage | null> {
    return withRedis(async (redis) => {
      const message = parseMessage(await redis.get(msgKey(messageId)));
      if (!message || message.sessionId !== sessionId) return null;
      return message;
    });
  },

  /** 全量消息（按 seq 正序；分页接口优先使用 listMessagesPage） */
  async listMessages(sessionId: string): Promise<StoredGuestChatMessage[]> {
    return withRedis(async (redis) => {
      await touchSession(redis, sessionId);
      const ids = await redis.zrange(msgsKey(sessionId), 0, -1);
      return fetchMessagesByIds(redis, ids);
    });
  },

  /** 按 seq 游标分页：返回一页正序消息（旧→新）与是否还有更早 */
  async listMessagesPage(
    sessionId: string,
    beforeSeq: number | undefined,
    limit: number,
  ): Promise<{ messages: StoredGuestChatMessage[]; hasMore: boolean }> {
    return withRedis(async (redis) => {
      await touchSession(redis, sessionId);
      const key = msgsKey(sessionId);
      let ids: string[];
      let hasMore: boolean;
      if (beforeSeq !== undefined) {
        ids = await redis.zrevrangebyscore(
          key,
          `(${beforeSeq}`,
          "-inf",
          "LIMIT",
          0,
          limit + 1,
        );
        hasMore = ids.length > limit;
        if (hasMore) ids = ids.slice(0, limit);
        ids.reverse();
      } else {
        ids = await redis.zrevrange(key, 0, limit);
        hasMore = ids.length > limit;
        if (hasMore) ids = ids.slice(0, limit);
        ids.reverse();
      }
      return { messages: await fetchMessagesByIds(redis, ids), hasMore };
    });
  },

  /**
   * 原子追加消息：幂等索引已存在返回 DUPLICATE；关闭返回 CLOSED；会话日条数超限返回 QUOTA。
   * 调用方传入的消息对象不需要 seq（由 Lua 分配并写回）。
   */
  async appendMessage(
    message: Omit<StoredGuestChatMessage, "seq">,
    options: {
      sessionMsgDailyLimit: number;
      dayKey: string;
      /** 缺省 TABLE（兼容现有桌聊调用） */
      scope?: GuestChatScope;
      /** 缺省 GUEST_CHAT_REDIS_TTL_SECONDS；门店咨询传 30 天 */
      ttlSeconds?: number;
      /** 门店咨询访客标签 */
      guestLabel?: string | null;
    },
  ): Promise<AppendGuestChatResult> {
    return withRedis(async (redis) => {
      const preview =
        message.kind === "IMAGE" ? "[图片]" : (message.content ?? "").slice(0, 80);
      const lastAtMs = Date.parse(message.createdAt) || Date.now();
      const result = (await redis.eval(
        APPEND_SCRIPT,
        8,
        metaKey(message.sessionId),
        msgsKey(message.sessionId),
        guestMsgsKey(message.sessionId),
        msgKey(message.id),
        clientKey(message.sessionId, message.clientMsgId),
        storeSessionsKey(message.storeId),
        STORES_KEY,
        sessionQuotaKey(message.sessionId, options.dayKey),
        message.id,
        JSON.stringify(message),
        message.storeId,
        String(options.sessionMsgDailyLimit),
        message.kind,
        preview,
        message.senderType,
        message.createdAt,
        String(lastAtMs),
        String(options.ttlSeconds ?? TTL_SECONDS),
        options.dayKey,
        message.senderType === "GUEST" ? "1" : "0",
        message.sessionId,
        options.scope ?? "TABLE",
        options.guestLabel ?? "",
      )) as unknown[];
      const status = String(result?.[0] ?? "");
      if (status === "DUPLICATE") {
        const existingId = String(result?.[1] ?? "");
        const existing = existingId ? parseMessage(await redis.get(msgKey(existingId))) : null;
        if (existing) return { status: "DUPLICATE", message: existing };
        return { status: "CLOSED" };
      }
      if (status === "CLOSED") return { status: "CLOSED" };
      if (status === "QUOTA") return { status: "QUOTA" };
      if (status === "STORE_MISMATCH") return { status: "STORE_MISMATCH" };
      const saved = parseMessage(String(result?.[2] ?? ""));
      if (!saved) throw unavailableError();
      return { status: "OK", message: saved };
    });
  },

  /**
   * 门店咨询线程建档（空线程即可出现在状态接口；无消息不会进入员工总览）。
   * 同 threadId 已存在时不覆盖 storeId/scope，返回 false 表示冲突或已存在。
   */
  async ensureSessionMeta(
    sessionId: string,
    input: { storeId: string; scope: GuestChatScope; guestLabel: string | null; ttlSeconds?: number },
  ): Promise<boolean> {
    return withRedis(async (redis) => {
      const existingStore = await redis.hget(metaKey(sessionId), "storeId");
      if (existingStore) return existingStore === input.storeId;
      const ttl = input.ttlSeconds ?? TTL_SECONDS;
      await redis
        .multi()
        .hset(metaKey(sessionId), {
          storeId: input.storeId,
          scope: input.scope,
          guestLabel: input.guestLabel ?? "",
          closed: "0",
          seq: "0",
        })
        .expire(metaKey(sessionId), ttl)
        .exec();
      return true;
    });
  },

  /**
   * 只读查看 meta（不续期 TTL）：列表/总览/定时清理等巡检路径必须用本方法，
   * 否则轮询会把已经不再活跃的会话（包括 30 天到期的门店咨询）无限续命。
   */
  async peekSessionMeta(sessionId: string): Promise<StoredGuestChatSessionMeta | null> {
    return withRedis(async (redis) => {
      const raw = await redis.hgetall(metaKey(sessionId));
      return parseSessionMeta(raw);
    });
  },

  /** 读取 meta 并滑动续期（进入会话 / 鉴权 / 发消息等真实访问路径） */
  async getSessionMeta(sessionId: string): Promise<StoredGuestChatSessionMeta | null> {
    return withRedis(async (redis) => {
      await touchSession(redis, sessionId);
      const raw = await redis.hgetall(metaKey(sessionId));
      return parseSessionMeta(raw);
    });
  },

  async isSessionClosed(sessionId: string): Promise<boolean> {
    return withRedis(async (redis) => (await redis.hget(metaKey(sessionId), "closed")) === "1");
  },

  /** 关闭会话：只写关闭标记（不删消息，员工仍可只读直到 sweep） */
  async markSessionClosed(
    sessionId: string,
    storeId: string,
    status: "CLOSED" | "ABANDONED",
    closedAt: string,
  ): Promise<StoredGuestChatSessionMeta> {
    return withRedis(async (redis) => {
      await redis.eval(
        MARK_CLOSED_SCRIPT,
        1,
        metaKey(sessionId),
        storeId,
        closedAt,
        status,
        String(TTL_SECONDS),
      );
      const meta = await redis.hgetall(metaKey(sessionId));
      return {
        storeId: meta.storeId ?? storeId,
        scope: meta.scope === "STORE" ? "STORE" : "TABLE",
        guestLabel: meta.guestLabel || null,
        closed: true,
        closedAt: meta.closedAt ?? closedAt,
        status: meta.status ?? status,
        seq: Number(meta.seq ?? "0") || 0,
        lastKind: (meta.lastKind as GuestChatKind | undefined) ?? null,
        lastPreview: meta.lastPreview ?? null,
        lastSenderType: (meta.lastSenderType as GuestChatSenderType | undefined) ?? null,
        lastAt: meta.lastAt ?? null,
        lastAtMs: meta.lastAtMs ? Number(meta.lastAtMs) : null,
      };
    });
  },

  /** 某门店有聊天的 sessionId（按最近消息倒序；活跃/已结束由 service 结合 DB 与 meta 分类） */
  async listSessionIdsByStore(storeId: string): Promise<string[]> {
    return withRedis(async (redis) =>
      redis.zrevrange(storeSessionsKey(storeId), 0, -1),
    );
  },

  async listStores(): Promise<string[]> {
    return withRedis(async (redis) => redis.smembers(STORES_KEY));
  },

  /** 员工已读水位（只前进不倒退）；返回生效后的 readAt */
  async markRead(employeeId: string, sessionId: string, at: string): Promise<string> {
    return withRedis(async (redis) => {
      const result = (await redis.eval(
        MARK_READ_SCRIPT,
        2,
        metaKey(sessionId),
        readKey(sessionId),
        employeeId,
        at,
        String(TTL_SECONDS),
      )) as unknown[];
      return String(result?.[1] ?? at);
    });
  },

  async getReadState(
    employeeId: string,
    sessionId: string,
  ): Promise<{ readAt: string; seq: number } | null> {
    return withRedis(async (redis) => {
      const raw = await redis.hget(readKey(sessionId), employeeId);
      if (!raw) return null;
      const sep = raw.indexOf("|");
      if (sep < 0) return null;
      const seq = Number(raw.slice(0, sep));
      const readAt = raw.slice(sep + 1);
      if (!Number.isFinite(seq)) return null;
      return { seq, readAt };
    });
  },

  /** 未读数：顾客消息中 seq 大于已读水位的条数（O(log N)，不遍历消息） */
  async countUnread(employeeId: string, sessionId: string): Promise<number> {
    return withRedis(async (redis) => {
      const readState = await this.getReadState(employeeId, sessionId);
      const readSeq = readState?.seq ?? 0;
      const [total, upToRead] = await Promise.all([
        redis.zcard(guestMsgsKey(sessionId)),
        readSeq > 0 ? redis.zcount(guestMsgsKey(sessionId), "-inf", readSeq) : Promise.resolve(0),
      ]);
      return Math.max(0, total - upToRead);
    });
  },

  async reserveMediaQuota(
    sessionId: string,
    storeId: string,
    dayKey: string,
    size: number,
    limits: GuestChatMediaQuotaLimits,
  ): Promise<ReserveMediaQuotaResult> {
    return withRedis(async (redis) => {
      const result = (await redis.eval(
        RESERVE_MEDIA_QUOTA_SCRIPT,
        2,
        sessionQuotaKey(sessionId, dayKey),
        storeQuotaKey(storeId, dayKey),
        String(size),
        String(limits.sessionCount),
        String(limits.sessionBytes),
        String(limits.storeCount),
        String(limits.storeBytes),
        String(TTL_SECONDS),
      )) as unknown[];
      const status = String(result?.[0] ?? "");
      if (status === "OK") return { status: "OK" };
      if (status === "SESSION_COUNT" || status === "SESSION_BYTES" || status === "STORE_COUNT" || status === "STORE_BYTES") {
        return { status };
      }
      throw unavailableError();
    });
  },

  async releaseMediaQuota(
    sessionId: string,
    storeId: string,
    dayKey: string,
    size: number,
  ): Promise<void> {
    await withRedis(async (redis) => {
      await redis.eval(
        RELEASE_MEDIA_QUOTA_SCRIPT,
        2,
        sessionQuotaKey(sessionId, dayKey),
        storeQuotaKey(storeId, dayKey),
        String(size),
      );
    });
  },

  async saveMedia(media: StoredGuestChatMedia, ttlSeconds: number = TTL_SECONDS): Promise<void> {
    return withRedis(async (redis) => {
      await redis.set(mediaKey(media.id), JSON.stringify(media), "EX", ttlSeconds);
      if ((media.status ?? "PENDING") === "PENDING") {
        const createdAtMs = Date.parse(media.createdAt) || Date.now();
        await redis.zadd(PENDING_MEDIA_KEY, createdAtMs, media.id);
      }
    });
  },

  /** 媒体绑定到消息：PENDING → ATTACHED，TTL 跟随会话（48h），并登记到会话媒体集合 */
  async attachMedia(mediaId: string, sessionId: string, messageId: string): Promise<void> {
    return withRedis(async (redis) => {
      const key = mediaKey(mediaId);
      const raw = await redis.get(key);
      if (!raw) return;
      try {
        const media = JSON.parse(raw) as StoredGuestChatMedia;
        media.status = "ATTACHED";
        await redis.set(key, JSON.stringify(media), "EX", TTL_SECONDS);
      } catch {
        return;
      }
      await redis.sadd(mediaSetKey(sessionId), mediaId);
      await redis.expire(mediaSetKey(sessionId), TTL_SECONDS);
      // 绑定成功即从 PENDING 回收索引移除，避免 30 分钟后被误回收
      await redis.zrem(PENDING_MEDIA_KEY, mediaId);
      // 发送成功后清除该会话待发送消息的 pending 关联（由 messageId 记录，便于 sweep 区分）
      await redis.hset(metaKey(sessionId), "lastMessageId", messageId);
      await redis.expire(metaKey(sessionId), TTL_SECONDS);
    });
  },

  async getMedia(mediaId: string): Promise<StoredGuestChatMedia | null> {
    return withRedis(async (redis) => {
      const raw = await redis.get(mediaKey(mediaId));
      if (!raw) return null;
      try {
        return JSON.parse(raw) as StoredGuestChatMedia;
      } catch {
        return null;
      }
    });
  },

  async getMediaTtl(mediaId: string): Promise<number> {
    return withRedis(async (redis) => redis.ttl(mediaKey(mediaId)));
  },

  async deleteMedia(mediaId: string): Promise<void> {
    return withRedis(async (redis) => {
      const raw = await redis.get(mediaKey(mediaId));
      await redis.del(mediaKey(mediaId));
      await redis.zrem(PENDING_MEDIA_KEY, mediaId);
      if (raw) {
        try {
          const media = JSON.parse(raw) as StoredGuestChatMedia;
          await redis.srem(mediaSetKey(media.sessionId), mediaId);
        } catch {
          // 元数据损坏时忽略集合清理
        }
      }
    });
  },

  /** PENDING 回收索引：返回 createdAtMs ≤ cutoffMs 的媒体元数据（丢失/已绑定的由上层清索引） */
  async listPendingMediaBefore(cutoffMs: number): Promise<StoredGuestChatMedia[]> {
    return withRedis(async (redis) => {
      const ids = await redis.zrangebyscore(PENDING_MEDIA_KEY, "-inf", cutoffMs);
      if (ids.length === 0) return [];
      const raws = await redis.mget(ids.map((id) => mediaKey(id)));
      const result: StoredGuestChatMedia[] = [];
      for (const raw of raws) {
        if (!raw) continue;
        try {
          const media = JSON.parse(raw) as StoredGuestChatMedia;
          if (media?.id && media.objectKey && media.status === "PENDING") result.push(media);
        } catch {
          // 损坏元数据跳过
        }
      }
      return result;
    });
  },

  async listPendingMediaIndexIdsBefore(cutoffMs: number): Promise<string[]> {
    return withRedis(async (redis) => redis.zrangebyscore(PENDING_MEDIA_KEY, "-inf", cutoffMs));
  },

  async removePendingMediaIndex(mediaIds: readonly string[]): Promise<void> {
    if (mediaIds.length === 0) return;
    await withRedis(async (redis) => {
      await redis.zrem(PENDING_MEDIA_KEY, ...mediaIds);
    });
  },

  async listSessionMediaIds(sessionId: string): Promise<string[]> {
    return withRedis(async (redis) => redis.smembers(mediaSetKey(sessionId)));
  },

  /**
   * 删除一个会话在 Redis 中的全部键（sweep 使用）；返回门店与媒体 id 列表供上层删文件。
   * 不删除 gc:meta:epoch 与门店集合里的门店。
   */
  async deleteSession(
    sessionId: string,
  ): Promise<{ storeId: string | null; media: Array<{ id: string; objectKey: string }> }> {
    return withRedis(async (redis) => {
      const meta = await redis.hgetall(metaKey(sessionId));
      const storeId = meta.storeId ?? null;
      const mediaIds = await redis.smembers(mediaSetKey(sessionId));
      const mediaRaw = mediaIds.length > 0 ? await redis.mget(mediaIds.map((id) => mediaKey(id))) : [];
      const media: Array<{ id: string; objectKey: string }> = [];
      for (const raw of mediaRaw) {
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as StoredGuestChatMedia;
          if (parsed.id && parsed.objectKey) media.push({ id: parsed.id, objectKey: parsed.objectKey });
        } catch {
          // 损坏元数据忽略
        }
      }
      const msgIds = await redis.zrange(msgsKey(sessionId), 0, -1);
      const clientKeys = await scanKeys(redis, `${PREFIX}session:${sessionId}:client:*`);
      const keys = [
        metaKey(sessionId),
        msgsKey(sessionId),
        guestMsgsKey(sessionId),
        readKey(sessionId),
        mediaSetKey(sessionId),
        ...msgIds.map((id) => msgKey(id)),
        ...mediaIds.map((id) => mediaKey(id)),
        ...clientKeys,
      ];
      if (keys.length > 0) {
        for (let i = 0; i < keys.length; i += 200) {
          await redis.del(...keys.slice(i, i + 200));
        }
      }
      if (storeId) await redis.zrem(storeSessionsKey(storeId), sessionId);
      return { storeId, media };
    });
  },

  async acquireSweepLock(token: string, ttlMs = 60_000): Promise<boolean> {
    return withRedis(async (redis) => {
      const result = await redis.set(SWEEP_LOCK_KEY, token, "PX", ttlMs, "NX");
      return result === "OK";
    });
  },

  async releaseSweepLock(token: string): Promise<void> {
    await withRedis(async (redis) => {
      await redis.eval(RELEASE_LOCK_SCRIPT, 1, SWEEP_LOCK_KEY, token);
    });
  },

  async counts(): Promise<GuestChatStoreCounts> {
    return withRedis(async (redis) => {
      const keys = await scanKeys(redis, `${PREFIX}*`);
      const counts: GuestChatStoreCounts = {
        sessionCount: 0,
        messageCount: 0,
        mediaCount: 0,
        readStateCount: 0,
      };
      for (const key of keys) {
        if (/^gc:session:[^:]+:meta$/.test(key)) counts.sessionCount += 1;
        else if (key.startsWith(`${PREFIX}msg:`)) counts.messageCount += 1;
        else if (key.startsWith(`${PREFIX}media:`)) counts.mediaCount += 1;
        else if (/^gc:session:[^:]+:read$/.test(key)) counts.readStateCount += 1;
      }
      return counts;
    });
  },

  /** 测试/迁移兜底：清空全部 gc:* 键（生产由 04:00 sweep 按会话状态清理，不会调用） */
  async resetAll(): Promise<GuestChatStoreCounts> {
    const removed = await this.counts();
    await withRedis(async (redis) => {
      const keys = await scanKeys(redis, `${PREFIX}*`);
      for (let i = 0; i < keys.length; i += 200) {
        await redis.del(...keys.slice(i, i + 200));
      }
    });
    return removed;
  },

  /** 供媒体配额阶段使用：会话/门店配额键名 */
  sessionQuotaKey,
  storeQuotaKey,
};