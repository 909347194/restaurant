import {
  SOCKET_EVENTS,
  type ConsumerChatClosedEventPayload,
  type ConsumerChatMessageEventPayload,
} from "@restaurant/shared/constants";
import type { RealtimeAdapter, RealtimeConnection, RealtimeStatus } from "./adapters.js";

export type ConsumerRealtimeScope = "session" | "cart" | "menu";

/**
 * 同桌协同轻提示：把实时事件翻译成一句口语提示。
 * - 只对「同桌其他人」触发，自己的操作返回 null（由页面自己的 toast 反馈）；
 * - 缺少 ownGuestId（旧凭据）时不提示，避免把自己的操作误报成同桌操作；
 * - 同桌提交订单后会连续收到 cart/session/order 事件，这里只在 order 事件提示一次。
 */
export function consumerRealtimeNotice(
  event: string,
  payload: unknown,
  ownGuestId?: string | null,
): string | null {
  if (!ownGuestId || !payload || typeof payload !== "object") return null;
  const p = payload as { actorGuestId?: string | null; reason?: string };
  if (!p.actorGuestId || p.actorGuestId === ownGuestId) return null;
  switch (event) {
    case SOCKET_EVENTS.CONSUMER_CART_UPDATED:
      return p.reason === "ORDER_SUBMITTED" ? null : "同桌刚更新了购物车";
    case SOCKET_EVENTS.CONSUMER_ORDER_UPDATED:
      return "同桌刚提交了一笔订单";
    case SOCKET_EVENTS.CONSUMER_SESSION_UPDATED:
      return p.reason === "CALL_UP" ? "同桌刚通知后厨开始上菜" : "同桌刚更新了本桌信息";
    default:
      return null;
  }
}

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
  /**
   * 本桌聊天新消息（consumer:chat:message）。
   * 注意：chat 事件**不走** onInvalidate / mapRealtimeEvent——每条消息都整页失效会重拉列表并冲掉乐观气泡。
   */
  onChatMessage?(payload: ConsumerChatMessageEventPayload): void;
  /** 本桌聊天会话已关闭（consumer:chat:closed） */
  onChatClosed?(payload: ConsumerChatClosedEventPayload): void;
}

/** 建立顾客实时通道：只做事件翻译与连接生命周期，具体缓存刷新由壳层注入 */
export function connectConsumerRealtime(
  adapter: RealtimeAdapter,
  token: string,
  callbacks: ConsumerRealtimeCallbacks,
): RealtimeConnection {
  return adapter.connect(token, {
    onEvent(event, payload) {
      if (event === SOCKET_EVENTS.CONSUMER_CHAT_MESSAGE) {
        callbacks.onChatMessage?.(payload as ConsumerChatMessageEventPayload);
        return;
      }
      if (event === SOCKET_EVENTS.CONSUMER_CHAT_CLOSED) {
        callbacks.onChatClosed?.(payload as ConsumerChatClosedEventPayload);
        return;
      }
      const scopes = mapRealtimeEvent(event);
      if (scopes) callbacks.onInvalidate(scopes, event, payload);
    },
    onStatus: callbacks.onStatus,
  });
}
