import { create } from "zustand";
import type { AuthUser } from "@restaurant/shared";

/**
 * 会话状态（唯一来源）。
 *
 * 四个状态刻意区分开，因为它们的 UI 应对完全不同：
 * - booting：冷启动读令牌中 → 显示启动图，不能闪一下登录页；
 * - authenticated：有明确用户 → 进业务；
 * - unauthenticated：确认未登录/已失效 → 登录页；
 * - unavailable：网络故障，无法确认登录态 → 给"重试"，绝不清掉令牌把用户踢出去。
 *
 * 只存"态"，不存动作：动作写在 session.actions.ts，便于单测与避免循环依赖。
 */
export type SessionStatus = "booting" | "authenticated" | "unauthenticated" | "unavailable";

export interface SessionState {
  status: SessionStatus;
  user: AuthUser | null;
  /** 被动登出原因（令牌过期/被服务端拒绝），登录页据此提示 */
  expiredReason: "expired" | "invalid" | null;
  /** 登录/改密提交中：用来禁用按钮，避免重复提交 */
  submitting: boolean;
  /** 最近一次认证相关错误（可读文案） */
  error: string | null;
}

export const initialSessionState: SessionState = {
  status: "booting",
  user: null,
  expiredReason: null,
  submitting: false,
  error: null,
};

export const useSessionStore = create<SessionState>(() => ({ ...initialSessionState }));
