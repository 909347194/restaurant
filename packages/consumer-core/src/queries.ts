import type { ConsumerApi } from "./api.js";

/** 集中式 query key：壳层（Vue Query / 未来 React Query）共用 */
export const consumerQueryKeys = {
  all: (sessionId: string) => ["consumer", sessionId] as const,
  session: (sessionId: string) => ["consumer", sessionId, "session"] as const,
  menu: (sessionId: string) => ["consumer", sessionId, "menu"] as const,
  cart: (sessionId: string) => ["consumer", sessionId, "cart"] as const,
  /** 顾客桌台聊天：状态与消息（消息列表本体在 guest-chat-session 控制器里，这里供壳层需失效/轮询时使用） */
  guestChatState: (sessionId: string) => ["consumer", sessionId, "guest-chat", "state"] as const,
  guestChatMessages: (sessionId: string) => ["consumer", sessionId, "guest-chat", "messages"] as const,
};

/** 会员账号（我的/我的订单）query key：与桌会话 key 分树，不影响游客缓存 */
export const consumerMemberQueryKeys = {
  all: () => ["consumer", "member"] as const,
  me: () => ["consumer", "member", "me"] as const,
  ordersRoot: () => ["consumer", "member", "orders"] as const,
  orders: (page: number, pageSize: number) =>
    ["consumer", "member", "orders", page, pageSize] as const,
};

/** 会员查询节奏：历史订单无需高频轮询，回页/下拉时刷新即可 */
export const CONSUMER_MEMBER_QUERY_TIMING = {
  meStaleMs: 5 * 60_000,
  ordersStaleMs: 15_000,
} as const;

export function createConsumerMemberQueryOptions(api: ConsumerApi, memberToken: string) {
  return {
    me: {
      queryKey: consumerMemberQueryKeys.me(),
      queryFn: () => api.getMe(memberToken),
      staleTime: CONSUMER_MEMBER_QUERY_TIMING.meStaleMs,
      retry: false,
    },
    orders: (page: number, pageSize: number) => ({
      queryKey: consumerMemberQueryKeys.orders(page, pageSize),
      queryFn: () => api.listMemberOrders(memberToken, { page, pageSize }),
      staleTime: CONSUMER_MEMBER_QUERY_TIMING.ordersStaleMs,
      retry: false,
    }),
  };
}

/** 供壳层缓存失效使用的 key 分组 */
export const consumerInvalidateTargets = {
  session: (sessionId: string) => [consumerQueryKeys.session(sessionId)],
  menu: (sessionId: string) => [consumerQueryKeys.menu(sessionId)],
  cart: (sessionId: string) => [consumerQueryKeys.cart(sessionId)],
  /** 订单与汇总都在 session 读模型里，订单变更只需失效 session */
  orders: (sessionId: string) => [consumerQueryKeys.session(sessionId)],
};

/**
 * 两壳共用的 staleTime / 轮询节奏（毫秒）。
 * 实时通道正常时由事件失效驱动；断线/未接入实时时靠这里的轮询兜底，避免各端各写一套数字。
 */
export const CONSUMER_QUERY_TIMING = {
  sessionStaleMs: 5_000,
  sessionPollMs: 15_000,
  menuStaleMs: 30_000,
  menuPollMs: 60_000,
  cartPollMs: 15_000,
  /** 仅断线兜底轮询聊天状态；消息由 socket 追加，不轮询 */
  guestChatStatePollMs: 15_000,
} as const;

export function createConsumerQueryOptions(api: ConsumerApi, token: string, sessionId: string) {
  return {
    session: {
      queryKey: consumerQueryKeys.session(sessionId),
      queryFn: () => api.getSession(token),
      staleTime: CONSUMER_QUERY_TIMING.sessionStaleMs,
      refetchInterval: CONSUMER_QUERY_TIMING.sessionPollMs,
      retry: false,
    },
    menu: {
      queryKey: consumerQueryKeys.menu(sessionId),
      queryFn: () => api.getMenu(token),
      staleTime: CONSUMER_QUERY_TIMING.menuStaleMs,
      refetchInterval: CONSUMER_QUERY_TIMING.menuPollMs,
      retry: false,
    },
    cart: {
      queryKey: consumerQueryKeys.cart(sessionId),
      queryFn: () => api.getCart(token),
      staleTime: 0,
      refetchInterval: CONSUMER_QUERY_TIMING.cartPollMs,
      retry: false,
    },
  };
}

export type ConsumerQueryOptions = ReturnType<typeof createConsumerQueryOptions>;
