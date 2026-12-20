import { useEffect, useState } from "react";
import {
  connectConsumerRealtime,
  consumerInvalidateTargets,
  type RealtimeStatus,
} from "@restaurant/consumer-core";

import { queryClient } from "@/src/core/query/client";
import { consumerRealtimeAdapter } from "../adapters/realtime.adapter";
import { useOrderingStore } from "../ordering.store";

/**
 * 顾客点单的实时刷新。
 *
 * 复用 consumer-core 的事件→缓存失效映射（mapRealtimeEvent），App 端不重写一套判断：
 * 同桌 A 加菜后 B 的购物车要立刻变、菜单沽清后大家都要看到——
 * 这些语义已经固化在共享包里，两个壳（H5/App）行为天然一致。
 */
export function useOrderingRealtime(): RealtimeStatus {
  const session = useOrderingStore((state) => state.session);
  const [status, setStatus] = useState<RealtimeStatus>("disconnected");

  useEffect(() => {
    if (!session) {
      setStatus("disconnected");
      return;
    }

    const connection = connectConsumerRealtime(consumerRealtimeAdapter, session.token, {
      onInvalidate(scopes) {
        for (const scope of scopes) {
          const keyBuilder = consumerInvalidateTargets[scope];
          if (!keyBuilder) continue;
          void queryClient.invalidateQueries({ queryKey: keyBuilder(session.sessionId) });
        }
      },
      onStatus: setStatus,
    });

    return () => {
      connection.disconnect();
    };
  }, [session]);

  return status;
}
