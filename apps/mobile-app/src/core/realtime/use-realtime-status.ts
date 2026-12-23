import { useSyncExternalStore } from "react";

import { peekRealtimeStatus, subscribeRealtimeStatus, type RealtimeStatus } from "./socket";

/**
 * 员工实时通道的连接状态（全局单一快照）。
 *
 * 用途只有一个：让「实时驱动 + 轮询兜底」的页面按连接状态调整兜底间隔——
 * 在线时把轮询拉长（省电省流量），断线/重连中恢复短间隔（不能因为通道故障就显示更旧的数据）。
 * 不参与任何文案渲染，也不在页面上显示「已连接」这类技术状态。
 */
export function useRealtimeStatus(): RealtimeStatus {
  return useSyncExternalStore(subscribeRealtimeStatus, peekRealtimeStatus, peekRealtimeStatus);
}
