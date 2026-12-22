import { QueryClient } from "@tanstack/react-query";

/**
 * 服务端状态缓存：与 H5 的 Vue Query 保持同样的默认策略（失败不自动重试，避免重复下单类请求被放大）。
 * 小程序没有 window focus 事件，页面可见性刷新由页面生命周期（useDidShow）驱动。
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});