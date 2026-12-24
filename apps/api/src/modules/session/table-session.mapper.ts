/** session 映射：会话行 + 桌台展示字段 + 订单聚合 → 共享契约 TableSession。 */
import type { Order, TableSession } from "@restaurant/shared";
import type { SessionOrderAggregate } from "../order/order.index.js";
import type { TableSessionRow } from "./table-session.table.js";

export function toTableSession(input: {
  session: TableSessionRow;
  tableName: string;
  zone: string | null;
  aggregate: SessionOrderAggregate;
  orders?: Order[];
}): TableSession {
  const { session, aggregate } = input;
  return {
    id: session.id,
    storeId: session.storeId,
    tableId: session.tableId,
    tableName: input.tableName,
    zone: input.zone,
    status: session.status as TableSession["status"],
    partySize: session.partySize,
    openedBy: session.openedBy,
    openedByName: session.openedByName,
    source: session.source as TableSession["source"],
    openedAt: session.openedAt.toISOString(),
    settledAt: session.settledAt ? session.settledAt.toISOString() : null,
    closedAt: session.closedAt ? session.closedAt.toISOString() : null,
    remark: session.remark,
    orderCount: aggregate.orderCount,
    totalAmount: aggregate.totalAmount,
    paidAmount: aggregate.paidAmount,
    unpaidAmount: aggregate.unpaidAmount,
    unpaidCount: aggregate.unpaidCount,
    serving: aggregate.serving,
    ...(input.orders ? { orders: input.orders } : {}),
  };
}
