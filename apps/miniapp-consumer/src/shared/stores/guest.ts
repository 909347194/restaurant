import { create } from "zustand";

import { isCredentialExpired, type StorageAdapter } from "@restaurant/consumer-core";

import { storageAdapter } from "@/platform/storage";

import { CURRENT_SESSION_ID_STORAGE_KEY, guestStorageKey } from "@/shared/constants/storage";

/**
 * 游客会话（桌会话）凭据：与 H5 的 `consumer_guest:${sessionId}` 分开存，互不覆盖。
 * 同一 store 可按 sessionId 存多份（切桌/同事先扫另一张桌码时不丢当前会话）。
 */
export interface GuestCredential {
  sessionId: string;
  sessionToken: string;
  /** 游客标识：用于区分实时事件里的「我」与「同桌」（旧凭据缺失也不影响点单） */
  guestId?: string;
  expiresAt?: string;
}

export interface GuestState {
  currentSessionId: string | null;
  credentials: Record<string, GuestCredential>;
  /** 启动时从持久化恢复最近一次桌会话（过期/损坏自动清理） */
  hydrateCurrent: (storage?: StorageAdapter) => GuestCredential | null;
  /** 读取已保存的游客凭据（从传入的存储适配器） */
  load: (sessionId: string, storage?: StorageAdapter) => GuestCredential | null;
  save: (credential: GuestCredential, storage?: StorageAdapter) => void;
  setCurrent: (sessionId: string | null) => void;
  remove: (sessionId: string, storage?: StorageAdapter) => void;
  clear: (storage?: StorageAdapter) => void;
}

function parseCredential(raw: string | null): GuestCredential | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GuestCredential>;
    if (
      typeof parsed.sessionId === "string" &&
      typeof parsed.sessionToken === "string" &&
      parsed.sessionId.length > 0 &&
      parsed.sessionToken.length > 0
    ) {
      return {
        sessionId: parsed.sessionId,
        sessionToken: parsed.sessionToken,
        ...(typeof parsed.guestId === "string" && parsed.guestId ? { guestId: parsed.guestId } : {}),
        expiresAt: typeof parsed.expiresAt === "string" ? parsed.expiresAt : undefined,
      };
    }
  } catch {
    // 损坏数据忽略
  }
  return null;
}

export const useGuestStore = create<GuestState>((set, get) => ({
  currentSessionId: null,
  credentials: {},

  hydrateCurrent(storage = storageAdapter) {
    const sessionId = storage.getItem(CURRENT_SESSION_ID_STORAGE_KEY);
    if (!sessionId) return null;
    const credential = get().load(sessionId, storage);
    if (!credential) storage.removeItem(CURRENT_SESSION_ID_STORAGE_KEY);
    return credential;
  },

  load(sessionId, storage = storageAdapter) {
    const credential = parseCredential(storage.getItem(guestStorageKey(sessionId)));
    if (!credential) {
      if (storage.getItem(CURRENT_SESSION_ID_STORAGE_KEY) === sessionId) {
        storage.removeItem(CURRENT_SESSION_ID_STORAGE_KEY);
      }
      set((state) => {
        const next = { ...state.credentials };
        delete next[sessionId];
        return {
          credentials: next,
          currentSessionId: state.currentSessionId === sessionId ? null : state.currentSessionId,
        };
      });
      return null;
    }
    if (isCredentialExpired(credential.expiresAt)) {
      storage.removeItem(guestStorageKey(sessionId));
      if (storage.getItem(CURRENT_SESSION_ID_STORAGE_KEY) === sessionId) {
        storage.removeItem(CURRENT_SESSION_ID_STORAGE_KEY);
      }
      set((state) => {
        const next = { ...state.credentials };
        delete next[sessionId];
        return {
          credentials: next,
          currentSessionId: state.currentSessionId === sessionId ? null : state.currentSessionId,
        };
      });
      return null;
    }
    storage.setItem(CURRENT_SESSION_ID_STORAGE_KEY, sessionId);
    set((state) => ({
      currentSessionId: sessionId,
      credentials: { ...state.credentials, [sessionId]: credential },
    }));
    return credential;
  },

  save(credential, storage = storageAdapter) {
    storage.setItem(guestStorageKey(credential.sessionId), JSON.stringify(credential));
    storage.setItem(CURRENT_SESSION_ID_STORAGE_KEY, credential.sessionId);
    set((state) => ({
      currentSessionId: credential.sessionId,
      credentials: { ...state.credentials, [credential.sessionId]: credential },
    }));
  },

  setCurrent(sessionId, storage = storageAdapter) {
    if (sessionId) storage.setItem(CURRENT_SESSION_ID_STORAGE_KEY, sessionId);
    else storage.removeItem(CURRENT_SESSION_ID_STORAGE_KEY);
    set({ currentSessionId: sessionId });
  },

  remove(sessionId, storage = storageAdapter) {
    storage.removeItem(guestStorageKey(sessionId));
    if (storage.getItem(CURRENT_SESSION_ID_STORAGE_KEY) === sessionId) {
      storage.removeItem(CURRENT_SESSION_ID_STORAGE_KEY);
    }
    set((state) => {
      const next = { ...state.credentials };
      delete next[sessionId];
      return {
        credentials: next,
        currentSessionId: state.currentSessionId === sessionId ? null : state.currentSessionId,
      };
    });
  },

  clear(storage = storageAdapter) {
    for (const sessionId of Object.keys(get().credentials)) {
      storage.removeItem(guestStorageKey(sessionId));
    }
    storage.removeItem(CURRENT_SESSION_ID_STORAGE_KEY);
    set({ currentSessionId: null, credentials: {} });
  },
}));