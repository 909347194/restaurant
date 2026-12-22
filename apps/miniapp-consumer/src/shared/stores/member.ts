import { create } from "zustand";

import {
  isCredentialExpired,
  type StorageAdapter,
} from "@restaurant/consumer-core";
import type { ConsumerMember } from "@restaurant/shared";

import { storageAdapter } from "@/platform/storage";

import { MEMBER_SESSION_STORAGE_KEY } from "@/shared/constants/storage";

/**
 * 微信登录后的会员态（只承载身份与令牌，不做积分/会员折扣展示）。
 * 游客可随时升级为微信登录，不强制登录、不阻断点单；账号令牌只用于「我的订单」。
 */
export interface MemberSession {
  /** 服务端会员 id */
  memberId: string;
  /** 服务端颁发的会员账号令牌（typ=member） */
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
  setSession: (session: MemberSession, storage?: StorageAdapter) => void;
  clear: (storage?: StorageAdapter) => void;
}

/** 会员态是否可用：令牌存在且未过期（过期提前 10s 判定） */
export function isMemberSessionValid(session: MemberSession | null | undefined): session is MemberSession {
  return Boolean(session?.token && session.memberId && !isCredentialExpired(session.expiresAt));
}

/** 由登录返回的会员资料组装本地会话（默认头像/微信用户占位由页面兜底） */
export function toMemberSession(input: {
  member: ConsumerMember;
  token: string;
  expiresAt: string;
}): MemberSession {
  return {
    memberId: input.member.id,
    token: input.token,
    expiresAt: input.expiresAt,
    nickname: input.member.nickname ?? undefined,
    avatarUrl: input.member.avatarUrl ?? undefined,
  };
}

function parseSession(raw: string | null): MemberSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<MemberSession>;
    if (
      typeof parsed.token === "string" &&
      parsed.token.length > 0 &&
      typeof parsed.memberId === "string" &&
      parsed.memberId.length > 0
    ) {
      const session: MemberSession = {
        memberId: parsed.memberId,
        token: parsed.token,
        expiresAt: typeof parsed.expiresAt === "string" ? parsed.expiresAt : undefined,
        nickname: typeof parsed.nickname === "string" ? parsed.nickname : undefined,
        avatarUrl: typeof parsed.avatarUrl === "string" ? parsed.avatarUrl : undefined,
      };
      return isMemberSessionValid(session) ? session : null;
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
    const raw = storage.getItem(MEMBER_SESSION_STORAGE_KEY);
    const session = parseSession(raw);
    // 过期/损坏的本地会员态立即清理，避免带着失效令牌请求 /me
    if (raw && !session) storage.removeItem(MEMBER_SESSION_STORAGE_KEY);
    set({ session, hydrated: true });
  },

  setSession(session, storage = storageAdapter) {
    storage.setItem(MEMBER_SESSION_STORAGE_KEY, JSON.stringify(session));
    set({ session, hydrated: true });
  },

  clear(storage = storageAdapter) {
    storage.removeItem(MEMBER_SESSION_STORAGE_KEY);
    set({ session: null, hydrated: true });
  },
}));
