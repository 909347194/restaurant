/**
 * 报表数据访问：直接聚合 orders + order_items，读下单快照，不 JOIN 实时主数据。
 * 数据范围由 service 用 store.scope 解析后传入 storeIds；repo 不自行放宽范围。
 * 设计见 docs/design/2026-12-19-财务跨店报表设计.md。
 */
import { and, desc, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import { REVENUE_ORDER_STATUSES } from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import { orderItems, orders } from "../order/order.table.js";

/** 日期区间：start 含，endExclusive 不含（内部用次日零点实现自然日闭区间）。 */
export interface SalesReportRange {
  start: Date;
  endExclusive: Date;
}

export interface StoreAggregateRow {
  storeId: string;
  orderCount: number;
  totalAmount: string;
}

export interface GoodsAggregateRow {
  goodsName: string;
  unit: string;
  quantity: number;
  weight: string;
  lineAmount: string;
}

/** 已收款 + 时间区间 + 门店集合，三处筛选口径唯一。 */
function buildWhere(range: SalesReportRange, storeIds: string[]): SQL {
  return and(
    inArray(orders.status, [...REVENUE_ORDER_STATUSES]),
    gte(orders.createdAt, range.start),
    lt(orders.createdAt, range.endExclusive),
    inArray(orders.storeId, storeIds),
  )!;
}

export const reportRepo = {
  /** 按门店聚合订单数与营收；空门店集合返回空，绝不退化成查全部。 */
  async aggregateByStore(range: SalesReportRange, storeIds: string[]): Promise<StoreAggregateRow[]> {
    if (storeIds.length === 0) return [];
    return db
      .select({
        storeId: orders.storeId,
        orderCount: sql<number>`count(*)::int`,
        totalAmount: sql<string>`coalesce(sum(${orders.totalAmount}), 0)`,
      })
      .from(orders)
      .where(buildWhere(range, storeIds))
      .groupBy(orders.storeId)
      .orderBy(desc(sql`sum(${orders.totalAmount})`));
  },

  /** 取符合筛选的订单 ID，供商品排行只聚合这些订单的行。 */
  async listOrderIds(range: SalesReportRange, storeIds: string[]): Promise<string[]> {
    if (storeIds.length === 0) return [];
    const rows = await db
      .select({ id: orders.id })
      .from(orders)
      .where(buildWhere(range, storeIds));
    return rows.map((r) => r.id);
  },

  /** 按订单行快照 (商品名,单位) 聚合，按销售额降序取前 20；都不 JOIN 实时主数据。 */
  async aggregateByGoods(orderIds: string[]): Promise<GoodsAggregateRow[]> {
    if (orderIds.length === 0) return [];
    return db
      .select({
        goodsName: orderItems.goodsName,
        unit: orderItems.unit,
        quantity: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int`,
        weight: sql<string>`coalesce(sum(${orderItems.weight}), 0)`,
        lineAmount: sql<string>`coalesce(sum(${orderItems.lineAmount}), 0)`,
      })
      .from(orderItems)
      .where(inArray(orderItems.orderId, orderIds))
      .groupBy(orderItems.goodsName, orderItems.unit)
      .orderBy(desc(sql`sum(${orderItems.lineAmount})`))
      .limit(20);
  },
};
