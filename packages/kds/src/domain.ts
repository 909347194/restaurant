/**
 * KDS 展示域纯函数：等待时长、状态色标。与 UI 框架无关，两端共用，避免两份展示逻辑漂移。
 * KDS 核心职责是"把顾客订单讲清楚"——这些函数服务于"理解订单"，不是流程管理。
 */
import type { KdsTicketEventPayload, Order } from "@restaurant/shared";

/** 等待分钟数：从已收款时间算起（未收款回退创建时间），钳到 0 */
export function waitMinutes(order: Order, now: number = Date.now()): number {
  const from = order.paidAt ?? order.createdAt;
  return Math.max(0, Math.floor((now - new Date(from).getTime()) / 60_000));
}

/** 工单状态色调（卡片边框 / 状态徽标），供各端套用自身设计令牌 */
export type KdsTone = "paid" | "preparing" | "other";
export function ticketTone(status: Order["status"]): KdsTone {
  if (status === "PREPARING") return "preparing";
  if (status === "PAID") return "paid";
  return "other";
}

/** 该事件是否属于指定门店（两端收到广播后据此决定是否刷新） */
export function eventMatchesStore(payload: KdsTicketEventPayload, storeId: string): boolean {
  return payload.storeId === storeId;
}

/**
 * 实时事件 → 需要刷新的范围。KDS 只关心本店工单队列，新单与状态变更都刷新同一份数据。
 * 返回 null 表示与本域无关（如顾客端事件），壳层可忽略。
 */
export type KdsRealtimeScope = "tickets";
export function mapKdsEvent(event: string): KdsRealtimeScope[] | null {
  switch (event) {
    case "kds:ticket:new":
    case "kds:ticket:changed":
      return ["tickets"];
    default:
      return null;
  }
}
