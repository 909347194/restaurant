import type { ConsumerClientPlatform } from "@restaurant/shared";
import type { ConsumerApi } from "./api.js";
import type { StorageAdapter } from "./adapters.js";

/** 本地保存的门店咨询凭证：一店一条线程，30 天令牌；换店互不覆盖 */
export interface StoreInquiryCredential {
  storeId: string;
  threadId: string;
  token: string;
  guestLabel: string;
  expiresAt: string;
}

export const STORE_INQUIRY_STORAGE_PREFIX = "consumer:store-inquiry:v1:";

export function storeInquiryStorageKey(storeId: string): string {
  return `${STORE_INQUIRY_STORAGE_PREFIX}${storeId}`;
}

export function readStoreInquiryCredential(
  storage: StorageAdapter,
  storeId: string,
): StoreInquiryCredential | null {
  try {
    const raw = storage.getItem(storeInquiryStorageKey(storeId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoreInquiryCredential> | null;
    if (
      !parsed ||
      parsed.storeId !== storeId ||
      typeof parsed.threadId !== "string" ||
      typeof parsed.token !== "string" ||
      typeof parsed.expiresAt !== "string"
    ) {
      return null;
    }
    // 预留 60 秒余量，避免临界过期时来回失败；过期后重新发起新线程
    if (Date.parse(parsed.expiresAt) <= Date.now() + 60_000) {
      storage.removeItem(storeInquiryStorageKey(storeId));
      return null;
    }
    return {
      storeId,
      threadId: parsed.threadId,
      token: parsed.token,
      guestLabel: parsed.guestLabel ?? "门店访客",
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

export function saveStoreInquiryCredential(
  storage: StorageAdapter,
  credential: StoreInquiryCredential,
): void {
  storage.setItem(storeInquiryStorageKey(credential.storeId), JSON.stringify(credential));
}

export function clearStoreInquiryCredential(storage: StorageAdapter, storeId: string): void {
  storage.removeItem(storeInquiryStorageKey(storeId));
}

/**
 * 取得某门店可用的咨询线程凭证：本地有未过期令牌直接复用，否则按门店创建一条新线程并落盘。
 * 多门店场景下每个 storeId 独立保存，切换门店不会串线程。
 */
export async function ensureStoreInquiryCredential(input: {
  api: ConsumerApi;
  storage: StorageAdapter;
  storeId: string;
  channel: ConsumerClientPlatform;
  memberToken?: string | null;
  forceNew?: boolean;
}): Promise<StoreInquiryCredential> {
  const { api, storage, storeId, channel, memberToken, forceNew } = input;
  if (!forceNew) {
    const existing = readStoreInquiryCredential(storage, storeId);
    if (existing) return existing;
  }
  const created = await api.createStoreInquiryThread({ storeId, channel }, { memberToken });
  const credential: StoreInquiryCredential = {
    storeId,
    threadId: created.threadId,
    token: created.token,
    guestLabel: created.guestLabel,
    expiresAt: created.expiresAt,
  };
  saveStoreInquiryCredential(storage, credential);
  return credential;
}
