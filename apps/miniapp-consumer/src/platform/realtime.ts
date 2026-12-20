import type { RealtimeAdapter } from "@restaurant/consumer-core";

/**
 * 实时通道适配器（桌会话同步：加菜、菜单变更、订单状态）。
 * 当前为占位实现：小程序无原生 Socket.IO，后续需评估
 *   a) 后端补小程序可用的 WebSocket 端点（首选，避免把 H5 的 socket.io 协议强塞进小程序）；
 *   b) 或在小程序端接兼容 WebSocket 的传输层。
 * 在接入前保持安全空实现，壳层用 React Query 轮询/页面 onShow 刷新兜底。
 */
export const realtimeAdapter: RealtimeAdapter = {
  connect(_token, handlers) {
    handlers.onStatus?.("disconnected");
    return {
      disconnect() {
        // no-op
      },
    };
  },
};