/**
 * TanStack Query 全局单例（唯一事实源）：
 * - main.ts 用它装配 VueQueryPlugin；
 * - 会话退出（auth.store.logout）等需要整体丢弃服务端数据缓存的地方共用同一实例。
 */
import { QueryClient } from '@tanstack/vue-query'

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      // 切回标签页时自动失效重取：桌面端/门店在另一窗口操作后，管理端回到前台即可看到最新状态
      refetchOnWindowFocus: true,
    },
  },
})
