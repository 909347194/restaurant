import type { ConsumerApi } from "./api.js";

/** 集中式 query key：壳层（Vue Query / 未来 React Query）共用 */
export const consumerQueryKeys = {
  all: (sessionId: string) => ["consumer", sessionId] as const,
  session: (sessionId: string) => ["consumer", sessionId, "session"] as const,
  menu: (sessionId: string) => ["consumer", sessionId, "menu"] as const,
  cart: (sessionId: string) => ["consumer", sessionId, "cart"] as const,
};

/** 供壳层缓存失效使用的 key 分组 */
export const consumerInvalidateTargets = {
  session: (sessionId: string) => [consumerQueryKeys.session(sessionId)],
  menu: (sessionId: string) => [consumerQueryKeys.menu(sessionId)],
  cart: (sessionId: string) => [consumerQueryKeys.cart(sessionId)],
  /** 订单与汇总都在 session 读模型里，订单变更只需失效 session */
  orders: (sessionId: string) => [consumerQueryKeys.session(sessionId)],
};

export function createConsumerQueryOptions(api: ConsumerApi, token: string, sessionId: string) {
  return {
    session: {
      queryKey: consumerQueryKeys.session(sessionId),
      queryFn: () => api.getSession(token),
      staleTime: 5_000,
      retry: false,
    },
    menu: {
      queryKey: consumerQueryKeys.menu(sessionId),
      queryFn: () => api.getMenu(token),
      staleTime: 30_000,
    },
    cart: {
      queryKey: consumerQueryKeys.cart(sessionId),
      queryFn: () => api.getCart(token),
      staleTime: 0,
    },
  };
}

export type ConsumerQueryOptions = ReturnType<typeof createConsumerQueryOptions>;
