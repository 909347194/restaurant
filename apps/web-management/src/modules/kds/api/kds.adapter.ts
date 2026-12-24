/**
 * web-management KDS 壳适配：把管理端请求层/实时层接进 @restaurant/kds 共享核心。
 * - HttpAdapter：注入管理端登录态（session token，由 http 拦截器负责）；
 * - RealtimeAdapter：复用管理端 socket 封装（鉴权/重连/READY 后 join-store）。
 */
import { http } from "@/api/http";
import { connectSocket, onKdsConfigChanged, onKdsTicket, socketConnected, subscribeStore } from "@/api/socket";
import type { HttpAdapter, RealtimeAdapter, RealtimeConnection } from "@restaurant/kds";

export const kdsHttpAdapter: HttpAdapter = {
  get<T>(path: string, query?: Record<string, string | string[]>) {
    return http.get<T>(path, { params: query });
  },
};

export function createWebKdsRealtimeAdapter(): RealtimeAdapter {
  connectSocket();
  return {
    connect(handlers) {
      const offNew = onKdsTicket({
        onNew: (p) => handlers.onEvent("kds:ticket:new", p),
        onChange: (p) => handlers.onEvent("kds:ticket:changed", p),
      });
      const offConfig = onKdsConfigChanged((p) => handlers.onEvent("kds:config:changed", p));
      const stopStatus = setInterval(() => {
        handlers.onStatus?.(socketConnected.value ? "connected" : "disconnected");
      }, 1000);
      return {
        disconnect() {
          offNew();
          offConfig();
          clearInterval(stopStatus);
        },
      } satisfies RealtimeConnection;
    },
    subscribeStore(storeId) {
      subscribeStore(storeId);
    },
  };
}
