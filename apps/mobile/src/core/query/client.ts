import { QueryClient, focusManager } from "@tanstack/react-query";
import { AppState, type AppStateStatus } from "react-native";
import { toApiError } from "../http/errors";

/**
 * 服务端状态层（TanStack Query）。
 *
 * 三条与「移动端现实」直接相关的设定：
 * 1. 重试只针对临时性错误（断网/超时/5xx/429），业务 4xx 不重试——重试权限错误没有意义；
 * 2. RN 没有 window focus，用 AppState 把「回到前台」映射成 focus，否则回前台数据永远是旧的；
 * 3. refetchOnWindowFocus 关掉后由 focusManager 统一触发，避免 Tab 切换也全量重拉把接口打爆。
 *
 * 待补：onlineManager + @react-native-community/netinfo（断网重连自动重拉）。
 * 现在没有 NetInfo 就不假装有——Query 默认认为在线，重连补救靠 focus 与手动下拉刷新。
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error) => failureCount < 2 && toApiError(error).transient,
      retryDelay: (attempt) => Math.min(1_000 * 2 ** attempt, 8_000),
      staleTime: 15_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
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
