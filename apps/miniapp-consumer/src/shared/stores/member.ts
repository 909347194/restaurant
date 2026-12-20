import { create } from "zustand";

import type { StorageAdapter } from "@restaurant/consumer-core";

import { storageAdapter } from "@/platform/storage";

import { MEMBER_SESSION_STORAGE_KEY } from "@/shared/constants/storage";

/**
 * 微信登录后的会员态（只承载身份与令牌，不做积分/会员折扣展示）。
 * 游客可随时升级为微信登录，不强制登录、不阻断点单。
 */
export interface MemberSession {
  /** 服务端颁发的会员访问令牌 */
  token: string;
  /** ISO 时间；缺省视为不过期 */
  expiresAt?: string;
  nickname?: string;
  avatarUrl?: string;
}

export interface MemberState {
  session: MemberSession | null;
  hydrated: boolean;
  hydrate: (storage?: StorageAdapter) => void;
  setSession: (session: MemberSession | null, storage?: StorageAdapter) => void;
  clear: (storage?: StorageAdapter) => void;
}

function parseSession(raw: string | null): MemberSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<MemberSession>;
    if (typeof parsed.token === "string" && parsed.token.length > 0) {
      return {
        token: parsed.token,
        expiresAt: typeof parsed.expiresAt === "string" ? parsed.expiresAt : undefined,
        nickname: typeof parsed.nickname === "string" ? parsed.nickname : undefined,
        avatarUrl: typeof parsed.avatarUrl === "string" ? parsed.avatarUrl : undefined,
      };
    }
  } catch {
    // 损坏数据忽略
  }
  return null;
}

export const useMemberStore = create<MemberState>((set) => ({
  session: null,
  hydrated: false,

  hydrate(storage = storageAdapter) {
    set({ session: parseSession(storage.getItem(MEMBER_SESSION_STORAGE_KEY)), hydrated: true });
  },

  setSession(session, storage = storageAdapter) {
    if (session) {
      storage.setItem(MEMBER_SESSION_STORAGE_KEY, JSON.stringify(session));
    } else {
      storage.removeItem(MEMBER_SESSION_STORAGE_KEY);
    }
    set({ session, hydrated: true });
  },

  clear(storage = storageAdapter) {
    storage.removeItem(MEMBER_SESSION_STORAGE_KEY);
    set({ session: null, hydrated: true });
  },
}));