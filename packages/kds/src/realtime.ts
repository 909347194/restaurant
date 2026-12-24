/**
 * KDS 实时订阅：把 Socket 事件翻译为"哪些范围需要刷新"，与具体 Socket 实现解耦。
 * 连接生命周期（鉴权/重连/READY 后 join-store）由壳层 RealtimeAdapter 负责；
 * 本模块只做事件分类 + 门店过滤，保证两端对"该不该刷新"的判断一致。
 */
import { SOCKET_EVENTS, type KdsTicketEventPayload } from "@restaurant/shared";
import type { RealtimeAdapter, RealtimeConnection, RealtimeStatus } from "./adapters.js";
import { eventMatchesStore, mapKdsEvent } from "./domain.js";

export interface KdsRealtimeCallbacks {
  /** 收到属于本店的 KDS 工单事件（已过滤门店） */
  onTicketEvent(event: string, payload: KdsTicketEventPayload): void;
  /** 收到属于本店的大屏配置变更事件（店长改了轮换/显示设置）→ 重新拉取配置 */
  onConfigEvent?(): void;
  onStatus?(status: RealtimeStatus): void;
}

const isTicketEvent = (event: string): boolean =>
  event === SOCKET_EVENTS.KDS_TICKET_NEW || event === SOCKET_EVENTS.KDS_TICKET_CHANGED;

/**
 * 建立 KDS 实时通道。
 * @param storeId 锁定门店：第二屏传设备身份门店、管理端传当前下拉门店；非本店事件直接丢弃。
 */
export function connectKdsRealtime(
  adapter: RealtimeAdapter,
  storeId: string,
  callbacks: KdsRealtimeCallbacks,
): RealtimeConnection {
  const conn = adapter.connect({
    onEvent(event, payload) {
      const scopes = mapKdsEvent(event);
      if (!scopes) return;
      if (event === SOCKET_EVENTS.KDS_CONFIG_CHANGED) {
        if (!eventMatchesStore(payload as { storeId?: string } | null, storeId)) return;
        callbacks.onConfigEvent?.();
        return;
      }
      if (!isTicketEvent(event)) return;
      const ticket = payload as KdsTicketEventPayload;
      if (!eventMatchesStore(ticket, storeId)) return;
      callbacks.onTicketEvent(event, ticket);
    },
    onStatus: callbacks.onStatus,
  });
  adapter.subscribeStore?.(storeId);
  return conn;
}
