import { useEffect, useRef } from "react";

import { connectStaffSocket } from "./socket";

/**
 * 订阅员工实时通道上的指定事件。
 *
 * 为什么单独抽一个 hook：
 * - 各页面只关心「我这一类数据变了」，不该自己管连接生命周期与退订；
 * - 连接由 `connectStaffSocket` 引用计数复用，页面卸载不会连带断掉其它模块的连接；
 * - handler 走 ref，调用方不必为了稳定引用写 useCallback，事件到达时也总用最新闭包；
 * - 页面不可用（无权限 / 未选门店）时传 `enabled=false`，完全不建立连接，避免无意义的长连接。
 *
 * 只看连接状态请用 `useRealtimeStatus`：状态是全局单一快照，不必为每个页面各建一条订阅。
 */
export function useStaffSocketEvents(
  events: readonly string[],
  handler: (event: string, payload: unknown) => void,
  enabled = true,
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  // 事件集合按内容比较：调用方常在渲染里写数组字面量，直接用引用会导致反复重连
  const eventsKey = events.join("|");

  useEffect(() => {
    if (!enabled) return;
    const wanted = new Set(eventsKey.split("|").filter(Boolean));
    return connectStaffSocket({
      onEvent: (event, payload) => {
        if (!wanted.has(event)) return;
        handlerRef.current(event, payload);
      },
    });
  }, [enabled, eventsKey]);
}
