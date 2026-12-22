/**
 * 小程序壳层的存储命名约定（与 H5 的 `consumer_guest:${sessionId}` 明确隔离）：
 * - 同一设备同时打开 H5 与小程序时 key 不冲突；
 * - 平台适配器（platform/storage）只管读写，key 规则集中在这里。
 */
export const MINIAPP_STORAGE_PREFIX = "consumer_miniapp";

export function guestStorageKey(sessionId: string): string {
  return `${MINIAPP_STORAGE_PREFIX}:guest:${sessionId}`;
}

export const MEMBER_SESSION_STORAGE_KEY = `${MINIAPP_STORAGE_PREFIX}:member:session`;
export const CURRENT_SESSION_ID_STORAGE_KEY = `${MINIAPP_STORAGE_PREFIX}:current_session_id`;