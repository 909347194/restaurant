import { create } from "zustand";

/**
 * 顾客点单模式的会话态（App 内的"当前这桌"）。
 *
 * 只有扫码（桌码）才能进入，且令牌只活在这一顿饭：不落盘、不跨启动保留。
 * 与员工会话（core/auth）完全隔离——两套身份、两套令牌，任何情况下都不共用，
 * 否则会出现"店员用员工令牌点了顾客单"这种账目与责任都说不清的脏数据。
 */
export interface OrderingSession {
  /** 游客令牌（服务端签发，绑定 storeId + tableId + sessionId） */
  token: string;
  sessionId: string;
  storeId: string;
  tableName: string;
  /** 桌码原文，便于重新校验/续期 */
  qrCode: string;
}

export interface OrderingState {
  session: OrderingSession | null;
  enter: (session: OrderingSession) => void;
  leave: () => void;
}

export const useOrderingStore = create<OrderingState>((set) => ({
  session: null,
  enter: (session) => set({ session }),
  leave: () => set({ session: null }),
}));
