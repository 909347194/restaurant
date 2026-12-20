/**
 * TanStack Query 全局单例（唯一事实源）：
 * - main.ts 用它装配 VueQueryPlugin；
 * - 会话退出 / 会话失效 / 切换账号时整体清空（queryClient.clear()），
 *   避免上一个登录人的门店、菜品、订单、桌台等缓存残留给下一个人。
 */
import { QueryClient } from "@tanstack/vue-query";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
      refetchOnWindowFocus: true,
    },
  },
});