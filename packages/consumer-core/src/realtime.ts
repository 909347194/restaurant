import {
  SOCKET_EVENTS,
} from "@restaurant/shared/constants";
import type { RealtimeAdapter, RealtimeConnection, RealtimeStatus } from "./adapters.js";

export type ConsumerRealtimeScope = "session" | "cart" | "menu";

/** 把实时事件映射为壳层需要失效的 query 范围（与 UI 框架无关） */
export function mapRealtimeEvent(event: string): ConsumerRealtimeScope[] | null {
  switch (event) {
    case SOCKET_EVENTS.CONSUMER_CART_UPDATED:
      return ["cart"];
    case SOCKET_EVENTS.CONSUMER_SESSION_UPDATED:
    case SOCKET_EVENTS.CONSUMER_ORDER_UPDATED:
      return ["session", "cart"];
    case SOCKET_EVENTS.CONSUMER_MENU_CHANGED:
      // 菜单变化同时影响购物车行的可售状态与算价（售罄/下架/规格选项/改价），两者一起失效
      return ["menu", "cart"];
    case SOCKET_EVENTS.CONSUMER_STORE_UPDATED:
      // 门店公开配置/基础资料变更：主题模板、公告、点单开关、名称地址等同时影响会话与菜单/购物车
      return ["session", "menu", "cart"];
    default:
      return null;
  }
}

export interface ConsumerRealtimeCallbacks {
  onInvalidate(scopes: ConsumerRealtimeScope[], event: string, payload: unknown): void;
  onStatus?(status: RealtimeStatus): void;
}

/** 建立顾客实时通道：只做事件翻译与连接生命周期，具体缓存刷新由壳层注入 */
export function connectConsumerRealtime(
  adapter: RealtimeAdapter,
  token: string,
  callbacks: ConsumerRealtimeCallbacks,
): RealtimeConnection {
  return adapter.connect(token, {
    onEvent(event, payload) {
      const scopes = mapRealtimeEvent(event);
      if (scopes) callbacks.onInvalidate(scopes, event, payload);
    },
    onStatus: callbacks.onStatus,
  });
}
