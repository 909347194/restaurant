/**
 * App 内嵌 KDS 会话缓存（WebView / 浏览器 sessionStorage）：
 * - 入口票据是一次性的，兑换成功后地址栏会清掉 ticket；刷新页面或 WebView reload 时
 *   没有 ticket，若会话仍在有效期内，直接用缓存恢复看板，不再报“缺少后厨入口凭证”；
 * - 只缓存只读 KDS 令牌（8 小时、锁本店），放 sessionStorage，关闭标签页/WebView 即清除；
 * - 缓存里附带签票员工的 subject（仅从未验签的 JWT payload 解出，用于换票失败时核对身份），
 *   只做“能否复用”的本地判断，不参与任何服务端鉴权。
 */
import type { KdsEmbedSession } from "@restaurant/shared";

const CACHE_KEY = "restaurant.kds.embed.session.v1";
/** 剩余有效期不足 30 秒的会话不再复用，避免刚恢复就 401 */
export const KDS_EMBED_CACHE_MIN_REMAINING_MS = 30_000;

export interface KdsEmbedSessionCacheRecord {
  session: KdsEmbedSession;
  /** 签票员工 id（ticket payload.sub）；解析不到为 null */
  subject: string | null;
  savedAt: number;
}

export type KdsSessionStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function getKdsSessionStorage(): KdsSessionStorageLike | null {
  try {
    if (typeof window === "undefined") return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** 读取 ticket 里的员工/门店标识（不验签；只用于本地缓存匹配，不能当鉴权凭据） */
export function parseKdsEmbedTicketIdentity(
  ticket: string,
): { subject: string; storeId: string } | null {
  try {
    const payloadPart = ticket.split(".")[1];
    if (!payloadPart) return null;
    const base64 = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { sub?: unknown; storeId?: unknown };
    if (typeof payload.sub !== "string" || typeof payload.storeId !== "string") return null;
    return { subject: payload.sub, storeId: payload.storeId };
  } catch {
    return null;
  }
}

export function readKdsEmbedSessionCache(
  storage: KdsSessionStorageLike | null | undefined,
  now: number = Date.now(),
): KdsEmbedSessionCacheRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<KdsEmbedSessionCacheRecord> | null;
    const session = parsed?.session;
    if (
      !session ||
      typeof session.token !== "string" ||
      typeof session.expiresAt !== "string" ||
      typeof session.storeId !== "string" ||
      typeof session.storeName !== "string"
    ) {
      storage.removeItem(CACHE_KEY);
      return null;
    }
    const expiresAtMs = Date.parse(session.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs - now <= KDS_EMBED_CACHE_MIN_REMAINING_MS) {
      storage.removeItem(CACHE_KEY);
      return null;
    }
    return {
      session,
      subject: typeof parsed.subject === "string" ? parsed.subject : null,
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function writeKdsEmbedSessionCache(
  storage: KdsSessionStorageLike | null | undefined,
  session: KdsEmbedSession,
  subject: string | null,
): void {
  if (!storage) return;
  try {
    const record: KdsEmbedSessionCacheRecord = { session, subject, savedAt: Date.now() };
    storage.setItem(CACHE_KEY, JSON.stringify(record));
  } catch {
    // 存储不可用/配额满：不影响本次看板使用，下次重新换票
  }
}

export function clearKdsEmbedSessionCache(
  storage: KdsSessionStorageLike | null | undefined,
): void {
  if (!storage) return;
  try {
    storage.removeItem(CACHE_KEY);
  } catch {
    // 忽略
  }
}