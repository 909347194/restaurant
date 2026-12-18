/**
 * KDS 业务逻辑：按门店拉已收款/制作中的工单，读订单行快照。
 * 不引入新领域表——KDS 是订单数据的消费视图。设计见 docs/design/2026-12-19-KDS后厨设计.md。
 */
import { type KdsTicketStatus, type Order, type OrderItem } from "@restaurant/shared";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { toOrder, toOrderItem } from "../order/order.mapper.js";
import { orderRepo } from "../order/order.repo.js";

/** 工单：订单头 + 订单行快照（复用 Order schema，前端直接消费） */
export interface KdsTicket extends Order {
  items: OrderItem[];
}

/**
 * 工单列表：门店必填且须在数据范围内；只返回 KDS 关注状态（默认 PAID + PREPARING）。
 * 按创建时间升序（先来先做），一次查完订单头 + 批量取行，避免 N+1。
 */
export async function listTickets(input: {
  storeId: string;
  statuses?: readonly KdsTicketStatus[];
}): Promise<KdsTicket[]> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);

  const statuses = input.statuses?.length ? input.statuses : (["PAID", "PREPARING"] as const);
  const rows = await orderRepo.listByStatuses(input.storeId, statuses);
  if (rows.length === 0) return [];

  const itemsMap = await orderRepo.listItemsByOrderIds(rows.map((r) => r.id));
  return rows.map((row) => {
    const base = toOrder(row);
    return { ...base, items: (itemsMap.get(row.id) ?? []).map(toOrderItem) };
  });
}
