/**
 * settlement 数据访问：日结单 + 审计事件。
 * 读方法带门店范围 storeIds 强制过滤；写操作（锁定/反结）在 service 事务内直接用 tx 完成。
 */
import { and, asc, count, desc, eq, gte, inArray, lt, lte } from "drizzle-orm";
import { REVENUE_ORDER_STATUSES, type ListSettlementsQuery } from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import { orders } from "../order/order.table.js";
import { stores } from "../store/store.table.js";
import {
  dailySettlements,
  settlementEvents,
  type DailySettlementRow,
  type SettlementEventRow,
} from "./settlement.table.js";

export const settlementRepo = {
  async findById(id: string): Promise<DailySettlementRow | null> {
    const [row] = await db
      .select()
      .from(dailySettlements)
      .where(eq(dailySettlements.id, id))
      .limit(1);
    return row ?? null;
  },

  async findByStoreDate(storeId: string, bizDate: string): Promise<DailySettlementRow | null> {
    const [row] = await db
      .select()
      .from(dailySettlements)
      .where(
        and(
          eq(dailySettlements.storeId, storeId),
          eq(dailySettlements.bizDate, bizDate),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  /** 列表：按范围 storeIds 过滤（必传），可选门店/日期区间/状态。 */
  async list(
    storeIds: string[],
    query: ListSettlementsQuery,
  ): Promise<{ rows: Array<{ settlement: DailySettlementRow; storeName: string }>; total: number }> {
    const conditions = [inArray(dailySettlements.storeId, storeIds)];
    if (query.storeId) conditions.push(eq(dailySettlements.storeId, query.storeId));
    if (query.from) conditions.push(gte(dailySettlements.bizDate, query.from));
    if (query.to) conditions.push(lte(dailySettlements.bizDate, query.to));
    if (query.status) conditions.push(eq(dailySettlements.status, query.status));
    const where = and(...conditions)!;

    const rows = await db
      .select({ settlement: dailySettlements, storeName: stores.name })
      .from(dailySettlements)
      .innerJoin(stores, eq(stores.id, dailySettlements.storeId))
      .where(where)
      .orderBy(desc(dailySettlements.bizDate), desc(dailySettlements.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db.select({ total: count() }).from(dailySettlements).where(where);
    return { rows, total: totalRow?.total ?? 0 };
  },

  async listEvents(settlementId: string): Promise<SettlementEventRow[]> {
    return db
      .select()
      .from(settlementEvents)
      .where(eq(settlementEvents.settlementId, settlementId))
      .orderBy(desc(settlementEvents.createdAt));
  },

  /**
   * 日结对账清单的订单行：单店 × 北京自然日（按订单业务归属日 created_at 落在 [start, endExclusive)，
   * 状态取营收口径 REVENUE_ORDER_STATUSES），与资金日报/日结汇总同一取数口径，便于两边交叉核对。
   * 按收款时间升序（未收款的异常历史单排最后），再按单号稳定排序。
   */
  async listDayPaidOrders(storeId: string, start: Date, endExclusive: Date) {
    return db
      .select({
        id: orders.id,
        orderNo: orders.orderNo,
        storeId: orders.storeId,
        paidAt: orders.paidAt,
        paymentMethod: orders.paymentMethod,
        dineType: orders.dineType,
        tableNo: orders.tableNo,
        source: orders.source,
        totalAmount: orders.totalAmount,
        receivedAmount: orders.receivedAmount,
        changeAmount: orders.changeAmount,
        channelTxnNo: orders.channelTxnNo,
        paidByName: orders.paidByName,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(
        and(
          eq(orders.storeId, storeId),
          inArray(orders.status, [...REVENUE_ORDER_STATUSES]),
          gte(orders.createdAt, start),
          lt(orders.createdAt, endExclusive),
        ),
      )
      .orderBy(asc(orders.paidAt), asc(orders.orderNo));
  },
};
