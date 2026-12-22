import { QueryClient, focusManager } from "@tanstack/react-query";
import { AppState, type AppStateStatus } from "react-native";
import { toApiError } from "../http/errors";

/**
 * 服务端状态层（TanStack Query）。
 *
 * 三条与「移动端现实」直接相关的设定：
 * 1. 重试只针对临时性错误（断网/超时/5xx/429），业务 4xx 不重试——重试权限错误没有意义；
 * 2. RN 没有 window focus，用 AppState 把「回到前台」映射成 focus，否则回前台数据永远是旧的；
 * 3. 回前台自动更新：focusManager 由 AppState 驱动（见下），refetchOnWindowFocus 打开——
 *    从后台切回 App 时只重拉「已过期（staleTime 之后）」的查询；Tab 切换不触发 focusManager，不会全量重拉；
 * 4. 页面级同步由各页 useRefreshOnFocus 负责（切回页面静默刷新）；手动刷新只保留下拉手势。
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error) => failureCount < 2 && toApiError(error).transient,
      retryDelay: (attempt) => Math.min(1_000 * 2 ** attempt, 8_000),
      staleTime: 15_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    },
    mutations: {
      retry: false,
    },
  },
});

let appStateSubscription: { remove: () => void } | null = null;

/** 把 AppState 接到 Query 的 focus 体系（只需在根布局调用一次） */
export function bindQueryFocusToAppState(): void {
  if (appStateSubscription) return;

  const onChange = (state: AppStateStatus): void => {
    focusManager.setFocused(state === "active");
  };

  focusManager.setFocused(AppState.currentState === "active");
  appStateSubscription = AppState.addEventListener("change", onChange);
}
