/**
 * 报表数据访问：直接聚合 orders + order_items，读下单快照，不 JOIN 实时主数据。
 * 数据范围由 service 用 store.scope 解析后传入 storeIds；repo 不自行放宽范围。
 * 设计见 docs/design/2026-12-19-财务跨店报表设计.md。
 */
import { and, desc, eq, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import { REVENUE_ORDER_STATUSES, type SalesGranularity } from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import { employees } from "../employee/employee.table.js";
import { orderAdjustments } from "../order/order-adjustment.table.js";
import { orderItems, orders } from "../order/order.table.js";

/** 日期区间：start 含，endExclusive 不含（内部用次日零点实现自然日闭区间）。 */
export interface SalesReportRange {
  start: Date;
  endExclusive: Date;
}

/**
 * 成本聚合行：金额由 PG numeric 计算后以字符串回传，避免 JS 浮点误差。
 * 拆两段：salesCost = 销售耗用（SALE 扣减 − RETURN 冲回，按销售「应耗」），
 * wasteCost = 盘盈亏（COUNT_ADJUST：盘亏记正、盘盈冲减，就是行业说的 actual−theoretical 差额）。
 * goodsCost = salesCost + wasteCost = 实际耗用（对账：期初 + 采购 − 期末）。
 */
export interface CostAggregateRow {
  storeId: string;
  salesCost: string;
  wasteCost: string;
  /** 本期盘点差异流水条数：0 表示本期没核对过盘点单，损耗率无从谈起（不是「损耗为 0」） */
  countAdjustCount: string;
}

export interface CostTrendAggregateRow {
  bucket: string;
  goodsCost: string;
}

export interface PurchaseAggregateRow {
  storeId: string;
  purchaseAmount: string;
}

export interface InventoryValueRow {
  storeId: string;
  value: string;
}

export interface LaborAggregateRow {
  storeId: string;
  laborCost: string;
  /** 在职人数：人均产出（净销售额 ÷ 人数）与单店人效核算用 */
  staffCount: string;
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

export interface TrendAggregateRow {
  bucket: string;
  orderCount: number;
  totalAmount: string;
}

export interface DailySalesAggregateRow {
  bucket: string;
  storeId: string;
  orderCount: number;
  grossAmount: string;
}

export interface DailyAdjustmentAggregateRow {
  bucket: string;
  storeId: string;
  adjustmentCount: number;
  refundAmount: string;
  discountAmount: string;
}

export interface DailySalesDetailRow {
  id: string;
  orderNo: string;
  tableNo: string | null;
  storeId: string;
  status: string;
  totalAmount: string;
  createdAt: Date;
  /** 收款审计：历史已收款订单可能为 null */
  paymentMethod: string | null;
  paidByName: string | null;
  receivedAmount: string | null;
  changeAmount: string | null;
}

export interface DailyAdjustmentDetailRow {
  id: string;
  orderId: string;
  orderNo: string;
  storeId: string;
  type: string;
  amount: string;
  reason: string;
  operatorName: string;
  createdAt: Date;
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
  /**
   * 按日/月/年聚合销售额趋势；空门店集合返回空。
   * 只用 orders（已收款+时间+门店），不 JOIN 主数据，口径与汇总一致。
   * 用原生 SQL：drizzle 的 groupBy 对带参数的 to_char 表达式展开不稳定，fmt 来自白名单后用 sql.raw 注入。
   */
  async aggregateTrend(
    range: SalesReportRange,
    storeIds: string[],
    granularity: SalesGranularity,
  ): Promise<TrendAggregateRow[]> {
    if (storeIds.length === 0) return [];
    const fmt = granularity === "DAY" ? "YYYY-MM-DD" : granularity === "MONTH" ? "YYYY-MM" : "YYYY";
    const result = (await db.execute(sql`
      select to_char(created_at at time zone 'Asia/Shanghai', ${sql.raw(`'${fmt}'`)}) as bucket,
             count(*)::int as "orderCount",
             coalesce(sum(total_amount), 0)::text as "totalAmount"
      from orders
      where status in (${sql.join(REVENUE_ORDER_STATUSES.map((s) => sql`${s}`), sql`, `)})
        and created_at >= ${range.start}
        and created_at < ${range.endExclusive}
        and store_id in (${sql.join(storeIds.map((id) => sql`${id}`), sql`, `)})
      group by bucket
      order by bucket asc
    `)) as unknown as { rows: TrendAggregateRow[] };
    return result.rows;
  },

  /** 近 N 日反结次数：按门店统计 settlement_events.action = 'UNLOCK'（关联日结单拿门店）。 */
  async aggregateUnlockByStore(
    range: SalesReportRange,
    storeIds: string[],
  ): Promise<{ storeId: string; count: number }[]> {
    if (storeIds.length === 0) return [];
    const result = (await db.execute(sql`
      select ds.store_id::text as "storeId", count(*)::int as count
      from settlement_events se
      join daily_settlements ds on ds.id = se.settlement_id
      where se.action = 'UNLOCK'
        and se.created_at >= ${range.start}
        and se.created_at < ${range.endExclusive}
        and ds.store_id in (${sql.join(storeIds.map((id) => sql`${id}`), sql`, `)})
      group by ds.store_id
    `)) as unknown as { rows: { storeId: string; count: number }[] };
    return result.rows;
  },

  /** 近 N 日未收款单划菜（order_items.voided_at + voided_amount）按门店汇总。 */
  async aggregateVoidByStore(
    range: SalesReportRange,
    storeIds: string[],
  ): Promise<{ storeId: string; amount: string; count: number }[]> {
    if (storeIds.length === 0) return [];
    const result = (await db.execute(sql`
      select o.store_id::text as "storeId",
             coalesce(sum(oi.voided_amount), 0)::text as amount,
             count(*)::int as count
      from order_items oi
      join orders o on o.id = oi.order_id
      where oi.voided_at is not null
        and oi.voided_at >= ${range.start}
        and oi.voided_at < ${range.endExclusive}
        and oi.voided_amount > 0
        and o.store_id in (${sql.join(storeIds.map((id) => sql`${id}`), sql`, `)})
      group by o.store_id
    `)) as unknown as { rows: { storeId: string; amount: string; count: number }[] };
    return result.rows;
  },

  /** 近 N 日售后调整（order_adjustments.created_at + amount）按门店汇总。 */
  async aggregateAdjustmentAmountByStore(
    range: SalesReportRange,
    storeIds: string[],
  ): Promise<{ storeId: string; amount: string; count: number }[]> {
    if (storeIds.length === 0) return [];
    const result = (await db.execute(sql`
      select store_id::text as "storeId",
             coalesce(sum(amount), 0)::text as amount,
             count(*)::int as count
      from order_adjustments
      where created_at >= ${range.start}
        and created_at < ${range.endExclusive}
        and store_id in (${sql.join(storeIds.map((id) => sql`${id}`), sql`, `)})
      group by store_id
    `)) as unknown as { rows: { storeId: string; amount: string; count: number }[] };
    return result.rows;
  },

  /**
   * 销售报表·时段分布：按北京时间的下单小时（0–23）聚合已收款订单。
   * 口径与销售报表汇总一致（REVENUE_ORDER_STATUSES + created_at + total_amount）。
   */
  async aggregateByHour(
    range: SalesReportRange,
    storeIds: string[],
  ): Promise<{ hour: number; orderCount: number; totalAmount: string }[]> {
    if (storeIds.length === 0) return [];
    const result = (await db.execute(sql`
      select extract(hour from created_at at time zone 'Asia/Shanghai')::int as hour,
             count(*)::int as "orderCount",
             coalesce(sum(total_amount), 0)::text as "totalAmount"
      from orders
      where status in (${sql.join(REVENUE_ORDER_STATUSES.map((s) => sql`${s}`), sql`, `)})
        and created_at >= ${range.start}
        and created_at < ${range.endExclusive}
        and store_id in (${sql.join(storeIds.map((id) => sql`${id}`), sql`, `)})
      group by 1
      order by 1 asc
    `)) as unknown as { rows: { hour: number; orderCount: number; totalAmount: string }[] };
    return result.rows;
  },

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

  /**
   * 按订单行快照 (商品名,单位) 聚合，按销售额降序取前 20；都不 JOIN 实时主数据。
   * 过滤条件下推到 JOIN 后的 orders：不在应用层收集订单 ID 再拼 IN (...)。
   * 原因（审查 P1）：区间内订单量上万时，IN 列表会逼近 PG 单语句 65535 个绑定参数上限，
   * 且把全部主键搬进内存再回表，比一次 JOIN 慢一个量级。
   */
  async aggregateByGoods(range: SalesReportRange, storeIds: string[]): Promise<GoodsAggregateRow[]> {
    if (storeIds.length === 0) return [];
    return db
      .select({
        goodsName: orderItems.goodsName,
        unit: orderItems.unit,
        quantity: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int`,
        weight: sql<string>`coalesce(sum(${orderItems.weight}), 0)`,
        lineAmount: sql<string>`coalesce(sum(${orderItems.lineAmount}), 0)`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(buildWhere(range, storeIds))
      .groupBy(orderItems.goodsName, orderItems.unit)
      .orderBy(desc(sql`sum(${orderItems.lineAmount})`))
      .limit(20);
  },

  /**
   * 资金日报：按北京自然日 + 门店聚合已收款订单。
   * 用原生 SQL 固定 'YYYY-MM-DD' 分桶，避免 drizzle 对 to_char groupBy 的展开不稳定。
   */
  async aggregateDailySales(range: SalesReportRange, storeIds: string[]): Promise<DailySalesAggregateRow[]> {
    if (storeIds.length === 0) return [];
    const result = (await db.execute(sql`
      select to_char(created_at at time zone 'Asia/Shanghai', 'YYYY-MM-DD') as bucket,
             store_id::text as "storeId",
             count(*)::int as "orderCount",
             coalesce(sum(total_amount), 0)::text as "grossAmount"
      from orders
      where status in (${sql.join(REVENUE_ORDER_STATUSES.map((s) => sql`${s}`), sql`, `)})
        and created_at >= ${range.start}
        and created_at < ${range.endExclusive}
        and store_id in (${sql.join(storeIds.map((id) => sql`${id}`), sql`, `)})
      group by bucket, store_id
      order by bucket asc, store_id asc
    `)) as unknown as { rows: DailySalesAggregateRow[] };
    return result.rows;
  },

  /** 资金日报：按北京自然日 + 门店聚合售后调整。退款/退菜合并，折扣单列。 */
  async aggregateDailyAdjustments(
    range: SalesReportRange,
    storeIds: string[],
  ): Promise<DailyAdjustmentAggregateRow[]> {
    if (storeIds.length === 0) return [];
    const result = (await db.execute(sql`
      select to_char(created_at at time zone 'Asia/Shanghai', 'YYYY-MM-DD') as bucket,
             store_id::text as "storeId",
             count(*)::int as "adjustmentCount",
             coalesce(sum(case when type in ('REFUND','RETURN_ITEM') then amount else 0 end), 0)::text as "refundAmount",
             coalesce(sum(case when type = 'DISCOUNT' then amount else 0 end), 0)::text as "discountAmount"
      from order_adjustments
      where created_at >= ${range.start}
        and created_at < ${range.endExclusive}
        and store_id in (${sql.join(storeIds.map((id) => sql`${id}`), sql`, `)})
      group by bucket, store_id
      order by bucket asc, store_id asc
    `)) as unknown as { rows: DailyAdjustmentAggregateRow[] };
    return result.rows;
  },

  /** 日报依据：列出构成当日原始销售额的已收款订单。 */
  async listDailySalesDetails(
    range: SalesReportRange,
    storeIds: string[],
  ): Promise<DailySalesDetailRow[]> {
    if (storeIds.length === 0) return [];
    return db
      .select({
        id: orders.id,
        orderNo: orders.orderNo,
        tableNo: orders.tableNo,
        storeId: orders.storeId,
        status: orders.status,
        totalAmount: orders.totalAmount,
        createdAt: orders.createdAt,
        paymentMethod: orders.paymentMethod,
        paidByName: orders.paidByName,
        receivedAmount: orders.receivedAmount,
        changeAmount: orders.changeAmount,
      })
      .from(orders)
      .where(buildWhere(range, storeIds))
      .orderBy(desc(orders.createdAt), desc(orders.orderNo));
  },

  /** 日报依据：列出当日登记的售后调整，关联订单号便于穿透。 */
  async listDailyAdjustmentDetails(
    range: SalesReportRange,
    storeIds: string[],
  ): Promise<DailyAdjustmentDetailRow[]> {
    if (storeIds.length === 0) return [];
    return db
      .select({
        id: orderAdjustments.id,
        orderId: orderAdjustments.orderId,
        orderNo: orders.orderNo,
        storeId: orderAdjustments.storeId,
        type: orderAdjustments.type,
        amount: orderAdjustments.amount,
        reason: orderAdjustments.reason,
        operatorName: orderAdjustments.operatorName,
        createdAt: orderAdjustments.createdAt,
      })
      .from(orderAdjustments)
      .innerJoin(orders, eq(orders.id, orderAdjustments.orderId))
      .where(
        and(
          gte(orderAdjustments.createdAt, range.start),
          lt(orderAdjustments.createdAt, range.endExclusive),
          inArray(orderAdjustments.storeId, storeIds),
        ),
      )
      .orderBy(desc(orderAdjustments.createdAt), desc(orderAdjustments.id));
  },

  /**
   * 食材成本按门店聚合，拆「销售耗用 / 盘盈亏」两段：
   * - SALE 扣减记正成本、RETURN 冲回记负成本（这是按销售扣减口径的应耗）；
   * - COUNT_ADJUST 是盘点核对写入的差异：盘亏（qty_delta < 0）记正成本、盘盈（> 0）冲减成本。
   * 两段相加才是实际耗用（期初 + 采购 − 期末 = 实际耗用），损耗、漏损、超打都在第二段里。
   * 事实源是库存流水，不 JOIN 实时主数据；金额在 PG numeric 上计算。
   */
  async aggregateCost(range: SalesReportRange, storeIds: string[]): Promise<CostAggregateRow[]> {
    if (storeIds.length === 0) return [];
    const result = await db.execute(sql`
      select store_id as "storeId",
        coalesce(round(sum(case when type = 'SALE' then abs(qty_delta) * avg_cost_after
                                when type = 'RETURN' then -abs(qty_delta) * avg_cost_after end), 2), 0)::text as "salesCost",
        coalesce(round(sum(case when type = 'COUNT_ADJUST' then -qty_delta * avg_cost_after end), 2), 0)::text as "wasteCost",
        count(*) filter (where type = 'COUNT_ADJUST')::text as "countAdjustCount"
      from inventory_movements
      where created_at >= ${range.start} and created_at < ${range.endExclusive}
        and type in ('SALE', 'RETURN', 'COUNT_ADJUST')
        and store_id in (${sql.join(storeIds.map((id) => sql`${id}::uuid`), sql`, `)})
      group by store_id
    `);
    return (result as unknown as { rows: CostAggregateRow[] }).rows;
  },

  /** 采购入库金额：按审核入库时间（approved_at）与区间对齐，与库存流水同一时间基准。 */
  async aggregatePurchases(
    range: SalesReportRange,
    storeIds: string[],
  ): Promise<PurchaseAggregateRow[]> {
    if (storeIds.length === 0) return [];
    const result = await db.execute(sql`
      select store_id as "storeId", round(coalesce(sum(total_amount), 0), 2)::text as "purchaseAmount"
      from purchase_orders
      where status = 'APPROVED'
        and approved_at >= ${range.start} and approved_at < ${range.endExclusive}
        and store_id in (${sql.join(storeIds.map((id) => sql`${id}::uuid`), sql`, `)})
      group by store_id
    `);
    return (result as unknown as { rows: PurchaseAggregateRow[] }).rows;
  },

  /**
   * 截止某时点的库存账面金额（期初 / 期末估值）：
   * 数量 = 该时点前全部流水 qty_delta 之和；单价 = 该时点前最后一条流水的 avg_cost_after
   * （移动加权平均下它就是账面单价）。与「期初 + 采购 − 期末 = 实际耗用」的会计恒等式对齐。
   */
  async inventoryValueAt(boundary: Date, storeIds: string[]): Promise<InventoryValueRow[]> {
    if (storeIds.length === 0) return [];
    const inList = sql.join(storeIds.map((id) => sql`${id}::uuid`), sql`, `);
    const result = await db.execute(sql`
      with qty as (
        select store_id, goods_id, sum(qty_delta) as qty
        from inventory_movements
        where created_at < ${boundary} and store_id in (${inList})
        group by store_id, goods_id
      ),
      cost as (
        select store_id, goods_id, avg_cost_after,
          row_number() over (partition by store_id, goods_id order by created_at desc, id desc) as rn
        from inventory_movements
        where created_at < ${boundary} and store_id in (${inList})
      )
      select q.store_id as "storeId",
        coalesce(round(sum(case when q.qty > 0 then q.qty * c.avg_cost_after else 0 end), 2), 0)::text as "value"
      from qty q
      join cost c on c.store_id = q.store_id and c.goods_id = q.goods_id and c.rn = 1
      group by q.store_id
    `);
    return (result as unknown as { rows: InventoryValueRow[] }).rows;
  },

  /** 食材成本按北京自然日聚合（含盘盈亏，与汇总同口径），供成本趋势图按日对齐净销售额。 */
  async aggregateCostTrend(
    range: SalesReportRange,
    storeIds: string[],
  ): Promise<CostTrendAggregateRow[]> {
    if (storeIds.length === 0) return [];
    const result = await db.execute(sql`
      select to_char(created_at at time zone 'Asia/Shanghai', 'YYYY-MM-DD') as bucket,
        round(sum(case when type = 'SALE' then abs(qty_delta) * avg_cost_after
                       when type = 'RETURN' then -abs(qty_delta) * avg_cost_after
                       when type = 'COUNT_ADJUST' then -qty_delta * avg_cost_after end), 2)::text as "goodsCost"
      from inventory_movements
      where created_at >= ${range.start} and created_at < ${range.endExclusive}
        and type in ('SALE', 'RETURN', 'COUNT_ADJUST')
        and store_id in (${sql.join(storeIds.map((id) => sql`${id}::uuid`), sql`, `)})
      group by bucket
      order by bucket
    `);
    return (result as unknown as { rows: CostTrendAggregateRow[] }).rows;
  },

  /** 人员成本：在职员工月薪按门店汇总；总部（无门店）员工不摊入门店成本。 */
  async aggregateLabor(storeIds: string[]): Promise<LaborAggregateRow[]> {
    if (storeIds.length === 0) return [];
    const rows = await db
      .select({
        storeId: employees.storeId,
        laborCost: sql<string>`coalesce(sum(${employees.monthlySalary}), 0)::text`,
        staffCount: sql<string>`count(${employees.id})::text`,
      })
      .from(employees)
      .where(and(eq(employees.status, "ACTIVE"), inArray(employees.storeId, storeIds)))
      .groupBy(employees.storeId);
    return rows.filter((row): row is LaborAggregateRow => row.storeId !== null);
  },
};
