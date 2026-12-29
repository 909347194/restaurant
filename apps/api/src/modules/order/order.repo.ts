/**
 * order 数据访问：订单头 + 订单行快照。
 * 事务编排在 service（跨表 + 行锁）；repo 提供可组合的查询/写入单元。
 * 数据范围由 service 用 store.scope 校验后再调用，repo 不自行放宽。
 */
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { REVENUE_ORDER_STATUSES } from "@restaurant/shared";
import type { ListOrdersQuery, OrderStatus } from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import {
  orderItems,
  orders,
  type NewOrderItemRow,
  type NewOrderRow,
  type OrderItemRow,
  type OrderRow,
} from "./order.table.js";
import { tableSessions } from "../session/table-session.table.js";

/** 事务句柄类型（drizzle node-postgres） */
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 恒假条件：空门店集合时确保查不到任何订单，绝不退化成查全部 */
const NO_STORES: SQL = sql`false`;

export const orderRepo = {
  /** 单号序号：数据库序列，并发安全，且不受历史订单 created_at 调整影响。 */
  async nextOrderNoSeqInTx(tx: Tx): Promise<number> {
    const result = (await tx.execute(
      sql`select nextval('order_no_seq')::int as seq`,
    )) as unknown as { rows: Array<{ seq: number }> };
    const row = result.rows[0];
    if (!row) throw new Error("生成订单号失败：序列无返回");
    return row.seq;
  },

  async findById(id: string): Promise<OrderRow | null> {
    const [row] = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
    return row ?? null;
  },

  /** 顾客提交幂等：按门店 + 客户端提交键回读已生成订单 */
  async findByClientRequestId(storeId: string, clientRequestId: string): Promise<OrderRow | null> {
    const [row] = await db
      .select()
      .from(orders)
      .where(and(eq(orders.storeId, storeId), eq(orders.clientRequestId, clientRequestId)))
      .limit(1);
    return row ?? null;
  },

  async list(query: ListOrdersQuery, storeIds?: string[]): Promise<{ rows: OrderRow[]; total: number }> {
    const conditions: SQL[] = [];
    if (query.storeId) conditions.push(eq(orders.storeId, query.storeId));
    if (query.status) conditions.push(eq(orders.status, query.status));
    // 报表口径下钻：只算已收款（与 report 的 REVENUE_ORDER_STATUSES 同源），保证条数对得上
    if (query.paidOnly) conditions.push(inArray(orders.status, [...REVENUE_ORDER_STATUSES]));
    if (query.dineType) conditions.push(eq(orders.dineType, query.dineType));
    if (query.keyword) {
      const kw = `%${query.keyword}%`;
      conditions.push(or(ilike(orders.orderNo, kw), ilike(orders.tableNo, kw))!);
    }
    // 下单时间半开区间 [createdFrom, createdTo)：收银台「今日 / 近 7 天」检索在服务端分页过滤
    if (query.createdFrom) conditions.push(gte(orders.createdAt, new Date(query.createdFrom)));
    if (query.createdTo) conditions.push(lt(orders.createdAt, new Date(query.createdTo)));
    // 数据范围：非跨店调用方传可见门店集合；空集合必须查不到，不能退化成查全部
    if (storeIds !== undefined) {
      conditions.push(storeIds.length > 0 ? inArray(orders.storeId, storeIds) : NO_STORES);
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const rows = await db
      .select()
      .from(orders)
      .where(where)
      .orderBy(desc(orders.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db.select({ total: count() }).from(orders).where(where);
    return { rows, total: totalRow?.total ?? 0 };
  },

  /**
   * KDS：按门店+状态查工单，先来先做；状态集合由调用方限定。
   * 只返回「仍有未上有效菜」的订单：
   * - 整桌已上齐的订单/桌不再上屏（加菜生成新单后自然重新进入）；
   * - 已清台/废弃会话的残留菜不上屏；
   * - 无会话的旧口径订单/外带单维持原逻辑（不受会话状态影响）。
   */
  async listByStatuses(storeId: string, statuses: readonly string[]): Promise<OrderRow[]> {
    if (statuses.length === 0) return [];
    const rows = await db
      .select({ order: orders })
      .from(orders)
      .leftJoin(tableSessions, eq(tableSessions.id, orders.tableSessionId))
      .where(
        and(
          eq(orders.storeId, storeId),
          inArray(orders.status, [...statuses]),
          or(isNull(orders.tableSessionId), inArray(tableSessions.status, ["OPEN", "SETTLED"])),
          sql`exists (
            select 1 from order_items oi
            where oi.order_id = ${orders.id}
              and oi.voided_quantity < oi.quantity
              and oi.served_at is null
          )`,
        ),
      )
      .orderBy(asc(orders.createdAt));
    return rows.map((row) => row.order);
  },

  /** KDS：批量取多张单的订单行快照，按订单分组返回，避免 N+1 */
  async listItemsByOrderIds(orderIds: string[]): Promise<Map<string, OrderItemRow[]>> {
    const map = new Map<string, OrderItemRow[]>();
    if (orderIds.length === 0) return map;
    const rows = await db
      .select()
      .from(orderItems)
      .where(inArray(orderItems.orderId, orderIds))
      .orderBy(asc(orderItems.lineNo));
    for (const row of rows) {
      const list = map.get(row.orderId) ?? [];
      list.push(row);
      map.set(row.orderId, list);
    }
    return map;
  },

  async insertInTx(tx: Tx, values: NewOrderRow): Promise<OrderRow> {
    const [row] = await tx.insert(orders).values(values).returning();
    if (!row) throw new Error("创建订单失败");
    return row;
  },

  async insertItemsInTx(tx: Tx, values: NewOrderItemRow[]): Promise<OrderItemRow[]> {
    if (values.length === 0) return [];
    return tx.insert(orderItems).values(values).returning();
  },

  /** 按桌台会话聚合订单：会话列表/详情共用同一口径，避免两端各算一套 */
  async aggregateBySessions(sessionIds: string[]): Promise<
    Map<
      string,
      {
        orderCount: number;
        totalAmount: number;
        paidAmount: number;
        unpaidAmount: number;
        unpaidCount: number;
      }
    >
  > {
    const map = new Map<
      string,
      { orderCount: number; totalAmount: number; paidAmount: number; unpaidAmount: number; unpaidCount: number }
    >();
    if (sessionIds.length === 0) return map;
    const rows = await db
      .select({
        sessionId: orders.tableSessionId,
        // 已取消订单不计入订单数与金额：取消是作废，不是消费
        orderCount: sql<number>`count(*) filter (where ${orders.status} <> 'CANCELLED')::int`,
        totalAmount: sql<string>`coalesce(sum(${orders.totalAmount}) filter (where ${orders.status} <> 'CANCELLED'), 0)`,
        paidAmount: sql<string>`coalesce(sum(${orders.totalAmount}) filter (where ${orders.status} in ('PAID','PREPARING','COMPLETED')), 0)`,
        unpaidAmount: sql<string>`coalesce(sum(${orders.totalAmount}) filter (where ${orders.status} = 'CREATED'), 0)`,
        unpaidCount: sql<number>`count(*) filter (where ${orders.status} = 'CREATED')::int`,
      })
      .from(orders)
      .where(inArray(orders.tableSessionId, sessionIds))
      .groupBy(orders.tableSessionId);
    for (const row of rows) {
      if (!row.sessionId) continue;
      map.set(row.sessionId, {
        orderCount: Number(row.orderCount),
        totalAmount: Number(row.totalAmount),
        paidAmount: Number(row.paidAmount),
        unpaidAmount: Number(row.unpaidAmount),
        unpaidCount: Number(row.unpaidCount),
      });
    }
    return map;
  },

  /**
   * 按会话聚合出餐进度（有效菜行数/已上行数/待上且等叫中的行数）：
   * 只统计未取消订单且未整行退掉的行；一行算一道。独立查询避免与金额聚合 JOIN 放大。
   */
  async aggregateServingBySessions(
    sessionIds: string[],
  ): Promise<Map<string, { total: number; served: number; heldPending: number }>> {
    const map = new Map<string, { total: number; served: number; heldPending: number }>();
    if (sessionIds.length === 0) return map;
    const rows = await db
      .select({
        sessionId: orders.tableSessionId,
        total: sql<number>`count(*) filter (where ${orderItems.voidedQuantity} < ${orderItems.quantity})::int`,
        served: sql<number>`count(*) filter (where ${orderItems.voidedQuantity} < ${orderItems.quantity} and ${orderItems.servedAt} is not null)::int`,
        // 待上菜里来自「已等叫且未叫起」订单的行数：全部待上菜都等叫时，桌态是等叫而不是出餐中
        heldPending: sql<number>`count(*) filter (where ${orderItems.voidedQuantity} < ${orderItems.quantity} and ${orderItems.servedAt} is null and ${orders.holdAt} is not null and ${orders.calledAt} is null)::int`,
      })
      .from(orders)
      .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(and(inArray(orders.tableSessionId, sessionIds), sql`${orders.status} <> 'CANCELLED'`))
      .groupBy(orders.tableSessionId);
    for (const row of rows) {
      if (!row.sessionId) continue;
      map.set(row.sessionId, {
        total: Number(row.total),
        served: Number(row.served),
        heldPending: Number(row.heldPending),
      });
    }
    return map;
  },

  /** 时间窗内已收款订单按支付方式聚合（交班渠道汇总唯一口径：半开区间 [startedAt, endedAt)） */
  async aggregatePaidByChannel(
    storeId: string,
    startedAt: Date,
    endedAt: Date,
  ): Promise<Array<{ method: string | null; count: number; amount: number; changeAmount: number }>> {
    const rows = await db
      .select({
        method: orders.paymentMethod,
        count: sql<number>`count(*)::int`,
        amount: sql<string>`coalesce(sum(${orders.totalAmount}), 0)`,
        changeAmount: sql<string>`coalesce(sum(${orders.changeAmount}), 0)`,
      })
      .from(orders)
      .where(
        and(
          eq(orders.storeId, storeId),
          inArray(orders.status, ["PAID", "PREPARING", "COMPLETED"]),
          gte(orders.paidAt, startedAt),
          lt(orders.paidAt, endedAt),
        ),
      )
      .groupBy(orders.paymentMethod);
    return rows.map((r) => ({
      method: r.method,
      count: Number(r.count),
      amount: Number(r.amount),
      changeAmount: Number(r.changeAmount),
    }));
  },

  /** 批量查哪些会话存在有效（未取消）订单：幽灵会话释放判断用 */
  async listSessionIdsWithActiveOrders(sessionIds: string[]): Promise<string[]> {
    if (sessionIds.length === 0) return [];
    const rows = await db
      .selectDistinct({ sessionId: orders.tableSessionId })
      .from(orders)
      .where(and(inArray(orders.tableSessionId, sessionIds), sql`${orders.status} <> 'CANCELLED'`));
    return rows.map((r) => r.sessionId).filter((id): id is string => Boolean(id));
  },

  /** 会话内全部订单（按时间升序；取消单保留，供前端区分展示） */
  async listBySession(sessionId: string): Promise<OrderRow[]> {
    return db
      .select()
      .from(orders)
      .where(eq(orders.tableSessionId, sessionId))
      .orderBy(asc(orders.createdAt), asc(orders.id));
  },

  async listItems(orderId: string): Promise<OrderItemRow[]> {
    return db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.lineNo));
  },

  async updateStatusInTx(
    tx: Tx,
    id: string,
    patch: {
      status: OrderStatus;
      paidAt?: Date;
      preparingAt?: Date;
      completedAt?: Date;
      cancelledAt?: Date;
      cancelReason?: string | null;
    },
  ): Promise<OrderRow | null> {
    const [row] = await tx
      .update(orders)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(orders.id, id))
      .returning();
    return row ?? null;
  },

  async updateStatus(
    id: string,
    patch: {
      status: OrderStatus;
      paidAt?: Date;
      preparingAt?: Date;
      completedAt?: Date;
      cancelledAt?: Date;
      cancelReason?: string | null;
    },
  ): Promise<OrderRow | null> {
    const [row] = await db
      .update(orders)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(orders.id, id))
      .returning();
    return row ?? null;
  },

  /**
   * 收款落库：状态与审计字段在同一条 UPDATE 里写入。
   * 并发安全由调用方在事务内 SELECT ... FOR UPDATE 锁订单保证，repo 不自作主张放宽。
   */
  async payInTx(
    tx: Tx,
    id: string,
    patch: {
      paidAt: Date;
      paymentMethod: string;
      paidBy: string;
      paidByName: string;
      receivedAmount: string;
      changeAmount: string;
      /** 渠道交易流水号；现金/未登记为 null */
      channelTxnNo: string | null;
    },
  ): Promise<OrderRow | null> {
    const [row] = await tx
      .update(orders)
      .set({ status: "PAID", ...patch, updatedAt: new Date() })
      .where(eq(orders.id, id))
      .returning();
    return row ?? null;
  },

  /** 补录渠道流水号（对账清单）：只改该列与 updatedAt；调用方先锁订单头并做好状态/日结校验 */
  async updateChannelTxnNoInTx(
    tx: Tx,
    id: string,
    channelTxnNo: string,
  ): Promise<OrderRow | null> {
    const [row] = await tx
      .update(orders)
      .set({ channelTxnNo, updatedAt: new Date() })
      .where(eq(orders.id, id))
      .returning();
    return row ?? null;
  },

  // ---------- 未收款划菜（退菜）事务单元：调用方须已锁订单头 ----------

  /** 事务内锁订单头：串行化同一订单的并发划菜/取消/收款 */
  async lockByIdInTx(tx: Tx, id: string): Promise<OrderRow | null> {
    const [row] = await tx.select().from(orders).where(eq(orders.id, id)).for("update");
    return row ?? null;
  },

  /** 事务内读全部订单行（按行号升序），用于重算有效应收 */
  async listItemsInTx(tx: Tx, orderId: string): Promise<OrderItemRow[]> {
    return tx.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.lineNo));
  },

  /** 事务内写订单行已退数量/金额与留痕（快照原值 quantity/line_amount 不动） */
  async updateItemVoidInTx(
    tx: Tx,
    itemId: string,
    patch: {
      voidedQuantity: number;
      voidedAmount: string;
      voidReason: string;
      voidedAt: Date;
      voidedByName: string;
    },
  ): Promise<OrderItemRow | null> {
    const [row] = await tx
      .update(orderItems)
      .set(patch)
      .where(eq(orderItems.id, itemId))
      .returning();
    return row ?? null;
  },

  /** 事务内回写订单有效应收（未收款划菜后 total_amount = Σ 有效行金额） */
  async updateTotalAmountInTx(tx: Tx, id: string, totalAmount: string): Promise<OrderRow | null> {
    const [row] = await tx
      .update(orders)
      .set({ totalAmount, updatedAt: new Date() })
      .where(eq(orders.id, id))
      .returning();
    return row ?? null;
  },
};
