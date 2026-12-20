import { useEffect, useState } from "react";

import { useQueryClient } from "@tanstack/react-query";

import {
  connectConsumerRealtime,
  consumerQueryKeys,
  type ConsumerRealtimeScope,
  type RealtimeStatus,
} from "@restaurant/consumer-core";

import { realtimeAdapter } from "@/platform";

/**
 * 当前桌会话实时通道：
 * - 事件 → 按 consumer-core 的 mapRealtimeEvent 失效对应 query（菜单变化同时失效 menu + cart）；
 * - 每次 connected（含首次连接与断线重连）都全量失效当前会话 query，覆盖首次连接竞态与断线期间漏掉的事件；
 * - 依赖 token 变化自动重建连接，页面卸载或凭据清空自动断开。
 * 实时不可用（未配置地址、握手失败、断线重连中）时由页面已有的轮询与 onShow 刷新兜底。
 */
export function useSessionRealtime(sessionId: string, token: string): RealtimeStatus {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>("disconnected");

  useEffect(() => {
    if (!sessionId || !token) {
      setStatus("disconnected");
      return;
    }

    let disposed = false;
    setStatus("disconnected");

    const connection = connectConsumerRealtime(realtimeAdapter, token, {
      onInvalidate(scopes: ConsumerRealtimeScope[]) {
        for (const scope of scopes) {
          const queryKey =
            scope === "menu"
              ? consumerQueryKeys.menu(sessionId)
              : scope === "cart"
                ? consumerQueryKeys.cart(sessionId)
                : consumerQueryKeys.session(sessionId);
          void queryClient.invalidateQueries({ queryKey });
        }
      },
      onStatus(next) {
        if (disposed) return;
        setStatus(next);
        if (next === "connected") {
          void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.all(sessionId) });
        }
      },
    });

    return () => {
      disposed = true;
      connection.disconnect();
    };
  }, [sessionId, token, queryClient]);

  return status;
}
