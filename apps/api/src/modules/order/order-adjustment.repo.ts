/**
 * 售后调整数据访问：调整单 + 退菜明细。
 * 数据范围由 service 用 store.scope 解析后传入 storeIds；repo 不自行放宽。
 */
import { and, asc, count, desc, eq, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import type { ListOrderAdjustmentsQuery } from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import { orderAdjustmentItems, orderAdjustments, type NewOrderAdjustmentItemRow, type NewOrderAdjustmentRow, type OrderAdjustmentItemRow, type OrderAdjustmentRow } from "./order-adjustment.table.js";
import { orderItems, orders, type OrderItemRow, type OrderRow } from "./order.table.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const NO_STORES: SQL = sql`false`;

export interface AdjustmentRange {
  start: Date;
  endExclusive: Date;
}

export const adjustmentRepo = {
  /** 创建调整前锁订单头，串行化同一订单的累计金额校验。 */
  async lockOrderInTx(tx: Tx, orderId: string): Promise<OrderRow | null> {
    const [row] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    return row ?? null;
  },

  async listOrderItemsInTx(tx: Tx, orderId: string, itemIds: string[]): Promise<OrderItemRow[]> {
    if (itemIds.length === 0) return [];
    return tx
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.orderId, orderId), inArray(orderItems.id, itemIds)));
  },

  /** 同一订单已登记调整金额合计（正数）。 */
  async sumAmountByOrderIdInTx(tx: Tx, orderId: string): Promise<number> {
    const result = (await tx.execute(sql`
      select coalesce(sum(amount), 0)::text as total
      from order_adjustments
      where order_id = ${orderId}
    `)) as unknown as { rows: Array<{ total: string }> };
    return Number(result.rows[0]?.total ?? 0);
  },

  /** 同一订单行已退数量合计，用于累计退菜校验。 */
  async sumReturnedQuantityInTx(tx: Tx, orderItemIds: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (orderItemIds.length === 0) return map;
    const rows = await tx
      .select({
        orderItemId: orderAdjustmentItems.orderItemId,
        total: sql<number>`coalesce(sum(${orderAdjustmentItems.quantity}), 0)::int`,
      })
      .from(orderAdjustmentItems)
      .where(inArray(orderAdjustmentItems.orderItemId, orderItemIds))
      .groupBy(orderAdjustmentItems.orderItemId);
    for (const row of rows) map.set(row.orderItemId, row.total);
    return map;
  },

  /** 同一订单行已退金额合计（正数），用于「退剩余」时避免分次比例折算的尾差。 */
  async sumReturnedAmountInTx(tx: Tx, orderItemIds: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (orderItemIds.length === 0) return map;
    const rows = await tx
      .select({
        orderItemId: orderAdjustmentItems.orderItemId,
        total: sql<string>`coalesce(sum(${orderAdjustmentItems.amount}), 0)`,
      })
      .from(orderAdjustmentItems)
      .where(inArray(orderAdjustmentItems.orderItemId, orderItemIds))
      .groupBy(orderAdjustmentItems.orderItemId);
    for (const row of rows) map.set(row.orderItemId, Number(row.total));
    return map;
  },

  async insertInTx(tx: Tx, values: NewOrderAdjustmentRow): Promise<OrderAdjustmentRow> {
    const [row] = await tx.insert(orderAdjustments).values(values).returning();
    if (!row) throw new Error("创建售后调整失败");
    return row;
  },

  async insertItemsInTx(tx: Tx, values: NewOrderAdjustmentItemRow[]): Promise<OrderAdjustmentItemRow[]> {
    if (values.length === 0) return [];
    return tx.insert(orderAdjustmentItems).values(values).returning();
  },

  async list(
    query: ListOrderAdjustmentsQuery,
    storeIds?: string[],
  ): Promise<{ rows: Array<OrderAdjustmentRow & { orderNo: string }>; total: number }> {
    const conditions: SQL[] = [];
    if (query.orderId) conditions.push(eq(orderAdjustments.orderId, query.orderId));
    if (query.storeId) conditions.push(eq(orderAdjustments.storeId, query.storeId));
    if (query.type) conditions.push(eq(orderAdjustments.type, query.type));
    if (storeIds !== undefined) {
      conditions.push(storeIds.length > 0 ? inArray(orderAdjustments.storeId, storeIds) : NO_STORES);
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const joined = await db
      .select({ adjustment: orderAdjustments, orderNo: orders.orderNo })
      .from(orderAdjustments)
      .innerJoin(orders, eq(orders.id, orderAdjustments.orderId))
      .where(where)
      .orderBy(desc(orderAdjustments.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db.select({ total: count() }).from(orderAdjustments).where(where);
    return {
      rows: joined.map((row) => ({ ...row.adjustment, orderNo: row.orderNo })),
      total: totalRow?.total ?? 0,
    };
  },

  async listItemsByAdjustmentIds(adjustmentIds: string[]): Promise<Map<string, OrderAdjustmentItemRow[]>> {
    const map = new Map<string, OrderAdjustmentItemRow[]>();
    if (adjustmentIds.length === 0) return map;
    const rows = await db
      .select()
      .from(orderAdjustmentItems)
      .where(inArray(orderAdjustmentItems.adjustmentId, adjustmentIds))
      .orderBy(asc(orderAdjustmentItems.lineNo));
    for (const row of rows) {
      const list = map.get(row.adjustmentId) ?? [];
      list.push(row);
      map.set(row.adjustmentId, list);
    }
    return map;
  },

  /** 订单详情附带：一次查多笔订单的调整与明细，避免 N+1。 */
  async listByOrderIds(orderIds: string[]): Promise<Map<string, OrderAdjustmentRow[]>> {
    const map = new Map<string, OrderAdjustmentRow[]>();
    if (orderIds.length === 0) return map;
    const rows = await db
      .select()
      .from(orderAdjustments)
      .where(inArray(orderAdjustments.orderId, orderIds))
      .orderBy(asc(orderAdjustments.createdAt));
    for (const row of rows) {
      const list = map.get(row.orderId) ?? [];
      list.push(row);
      map.set(row.orderId, list);
    }
    return map;
  },

  /** 报表净额聚合：退款 + 退菜归入 refundAmount，折扣单独列出。 */
  async aggregateByStore(range: AdjustmentRange, storeIds: string[]): Promise<Array<{ storeId: string; refundAmount: string; discountAmount: string }>> {
    if (storeIds.length === 0) return [];
    return db
      .select({
        storeId: orderAdjustments.storeId,
        refundAmount: sql<string>`coalesce(sum(case when ${orderAdjustments.type} in ('REFUND','RETURN_ITEM') then ${orderAdjustments.amount} else 0 end), 0)`,
        discountAmount: sql<string>`coalesce(sum(case when ${orderAdjustments.type} = 'DISCOUNT' then ${orderAdjustments.amount} else 0 end), 0)`,
      })
      .from(orderAdjustments)
      .where(
        and(
          gte(orderAdjustments.createdAt, range.start),
          lt(orderAdjustments.createdAt, range.endExclusive),
          inArray(orderAdjustments.storeId, storeIds),
        ),
      )
      .groupBy(orderAdjustments.storeId);
  },

  /**
   * 当班资金预警：单店当日（北京时间自然日）售后汇总。
   * 免单笔数直接取操作日志的 COMP 动作，口径与写入端「折扣覆盖整单即免单」完全一致，
   * 避免按金额近似误判分次折扣凑成整单免单的情形。
   */
  async aggregateTodaySummary(
    storeId: string,
    start: Date,
    endExclusive: Date,
  ): Promise<{
    refundAmount: number;
    discountAmount: number;
    totalAmount: number;
    adjustmentCount: number;
    refundCount: number;
    compCount: number;
  }> {
    const result = (await db.execute(sql`
      select
        coalesce(sum(amount), 0)::text as "totalAmount",
        coalesce(sum(case when type in ('REFUND','RETURN_ITEM') then amount else 0 end), 0)::text as "refundAmount",
        coalesce(sum(case when type = 'DISCOUNT' then amount else 0 end), 0)::text as "discountAmount",
        count(*)::int as "adjustmentCount",
        coalesce(count(*) filter (where type in ('REFUND','RETURN_ITEM')), 0)::int as "refundCount",
        (select count(*)::int from operation_logs
          where action = 'COMP' and store_id = ${storeId}
            and created_at >= ${start} and created_at < ${endExclusive}) as "compCount"
      from order_adjustments
      where store_id = ${storeId}
        and created_at >= ${start}
        and created_at < ${endExclusive}
    `)) as unknown as {
      rows: Array<{
        totalAmount: string;
        refundAmount: string;
        discountAmount: string;
        adjustmentCount: number;
        refundCount: number;
        compCount: number;
      }>;
    };
    const row = result.rows[0];
    return {
      totalAmount: Number(row?.totalAmount ?? 0),
      refundAmount: Number(row?.refundAmount ?? 0),
      discountAmount: Number(row?.discountAmount ?? 0),
      adjustmentCount: Number(row?.adjustmentCount ?? 0),
      refundCount: Number(row?.refundCount ?? 0),
      compCount: Number(row?.compCount ?? 0),
    };
  },
};
