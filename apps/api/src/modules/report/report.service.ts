/**
 * 销售报表业务逻辑：复用 resolveStoreScope 统一解析数据范围——
 * 财务/超管跨店，门店管理层（店长/经理/厨师长/副厨师长）按组织子树锁定本店。
 *  revenue 只算已收款订单；商品排行读订单行快照，不随商品改名变化。
 * 设计见 docs/design/2026-12-19-财务跨店报表设计.md。
 */
import { COST_DAYS_PER_MONTH, MEAL_PERIODS } from "@restaurant/shared";
import type {
  CostReport,
  CostReportQuery,
  CostStore,
  CostTrendPoint,
  HqRiskRefundStore,
  HqRiskSummary,
  HqRiskSummaryQuery,
  HqRiskUnlockStore,
  OverviewAlert,
  OverviewDailyTrend,
  OverviewDailyTrendCell,
  OverviewDailyTrendQuery,
  OverviewQuery,
  OverviewReport,
  OverviewStore,
  OverviewTargetSummary,
  StoreTarget,
  FundsDailyDetail,
  FundsDailyDetailsQuery,
  FundsDailyDetailsReport,
  FundsDailyQuery,
  FundsDailyReport,
  FundsDailyRow,
  OrderAdjustmentType,
  PaymentMethod,
  SalesByHourPeriod,
  SalesByHourQuery,
  SalesByHourReport,
  SalesGranularity,
  SalesReport,
  SalesReportQuery,
} from "@restaurant/shared";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { adjustmentRepo } from "../order/order-adjustment.repo.js";
import { storeRepo } from "../store/store.repo.js";
import { expenseRepo } from "../expense/expense.index.js";
import { targetRepo, toStoreTarget } from "../target/target.index.js";
import { reportRepo, type SalesReportRange } from "./report.repo.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** 中国餐饮按北京自然日对账：固定 +08:00 切分，避免 UTC 切分把 00:00-08:00 的营收算到前一天。 */
const REPORT_TZ = "+08:00";
const money = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const weight = (n: number): number => Math.round((n + Number.EPSILON) * 1000) / 1000;
/** 默认日期同样按北京自然日取，与区间切分口径一致。 */
const toISODate = (d: Date): string =>
  new Date(d.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
/** 日报依据展示北京时间，避免前端再猜时区。 */
const toBeijingDateTime = (value: Date): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(value);
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? "00";
  return `${pick("year")}-${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}`;
};

/** 解析日期范围：YYYY-MM-DD 两端都包含（内部用次日零点作排他上界）；缺省近 30 天含今天。 */
function resolveRange(query: { startDate?: string; endDate?: string }): {
  startDate: string;
  endDate: string;
  range: SalesReportRange;
} {
  const today = new Date();
  const endDate = query.endDate ?? toISODate(today);
  const startDate = query.startDate ?? toISODate(new Date(today.getTime() - 29 * DAY_MS));
  const start = new Date(`${startDate}T00:00:00.000${REPORT_TZ}`);
  const endExclusive = new Date(new Date(`${endDate}T00:00:00.000${REPORT_TZ}`).getTime() + DAY_MS);
  return { startDate, endDate, range: { start, endExclusive } };
}

/** 未指定粒度时按区间跨度推断：跨度大用月，跨度小用日，避免折线图点过密/过疏。 */
function resolveGranularity(startDate: string, endDate: string, hint?: SalesGranularity): SalesGranularity {
  if (hint) return hint;
  const spanDays = Math.round(
    (new Date(`${endDate}T00:00:00.000Z`).getTime() - new Date(`${startDate}T00:00:00.000Z`).getTime()) /
      DAY_MS,
  );
  return spanDays > 62 ? "MONTH" : "DAY";
}

function emptyReport(startDate: string, endDate: string, granularity: SalesGranularity): SalesReport {
  return {
    range: { startDate, endDate },
    granularity,
    summary: {
      orderCount: 0,
      totalAmount: 0,
      averageOrderAmount: 0,
      refundAmount: 0,
      discountAmount: 0,
      netAmount: 0,
    },
    trend: [],
    byStore: [],
    byGoods: [],
  };
}

/**
 * 销售报表：一次返回汇总 + 门店对比 + 商品排行。
 * 指定门店必须在可见范围内；无可见门店直接返回空报表，绝不查全部。
 */
export async function getSalesReport(query: SalesReportQuery): Promise<SalesReport> {
  const { startDate, endDate, range } = resolveRange(query);
  const granularity = resolveGranularity(startDate, endDate, query.granularity);
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  if (storeIds.length === 0) return emptyReport(startDate, endDate, granularity);

  const [byStoreRows, trendRows, byGoodsRows, adjustmentRows] = await Promise.all([
    reportRepo.aggregateByStore(range, storeIds),
    reportRepo.aggregateTrend(range, storeIds, granularity),
    // 商品排行在 SQL 里 JOIN orders 过滤，不再先收集订单 ID（避免 IN 列表撞参数上限）
    reportRepo.aggregateByGoods(range, storeIds),
    adjustmentRepo.aggregateByStore(range, storeIds),
  ]);

  // 门店名取主数据：门店本身不是历史敏感项，只有订单行快照才不 JOIN
  const adjustmentByStore = new Map(
    adjustmentRows.map((r) => [
      r.storeId,
      { refundAmount: Number(r.refundAmount), discountAmount: Number(r.discountAmount) },
    ]),
  );
  const allStoreIds = [
    ...new Set([...byStoreRows.map((r) => r.storeId), ...adjustmentRows.map((r) => r.storeId)]),
  ];
  const storeNames = new Map(
    (await storeRepo.listByIds(allStoreIds)).map((s) => [s.id, s.name]),
  );

  const byStore = allStoreIds.map((storeId) => {
    const sales = byStoreRows.find((r) => r.storeId === storeId);
    const adjustment = adjustmentByStore.get(storeId) ?? { refundAmount: 0, discountAmount: 0 };
    const totalAmount = money(Number(sales?.totalAmount ?? 0));
    const refundAmount = money(adjustment.refundAmount);
    const discountAmount = money(adjustment.discountAmount);
    return {
      storeId,
      storeName: storeNames.get(storeId) ?? "—",
      orderCount: sales?.orderCount ?? 0,
      totalAmount,
      refundAmount,
      discountAmount,
      netAmount: money(totalAmount - refundAmount - discountAmount),
    };
  });

  const orderCount = byStore.reduce((sum, r) => sum + r.orderCount, 0);
  const totalAmount = money(byStore.reduce((sum, r) => sum + r.totalAmount, 0));
  const refundAmount = money(byStore.reduce((sum, r) => sum + r.refundAmount, 0));
  const discountAmount = money(byStore.reduce((sum, r) => sum + r.discountAmount, 0));

  return {
    range: { startDate, endDate },
    granularity,
    summary: {
      orderCount,
      totalAmount,
      averageOrderAmount: orderCount > 0 ? money(totalAmount / orderCount) : 0,
      refundAmount,
      discountAmount,
      netAmount: money(totalAmount - refundAmount - discountAmount),
    },
    trend: trendRows.map((r) => ({
      label: r.bucket,
      orderCount: r.orderCount,
      totalAmount: money(Number(r.totalAmount)),
    })),
    byStore,
    byGoods: byGoodsRows.map((r) => ({
      goodsName: r.goodsName,
      unit: r.unit,
      quantity: r.quantity,
      weight: weight(Number(r.weight)),
      lineAmount: money(Number(r.lineAmount)),
    })),
  };
}

function emptyFundsDailyReport(startDate: string, endDate: string): FundsDailyReport {
  return {
    range: { startDate, endDate },
    rows: [],
    summary: {
      orderCount: 0,
      grossAmount: 0,
      refundAmount: 0,
      discountAmount: 0,
      netAmount: 0,
      adjustmentCount: 0,
    },
  };
}

/**
 * 门店资金日报：按北京自然日 + 门店输出真实订单与售后调整汇总。
 * 不做日结锁定、班次交接或支付流水，只解释已有订单和调整记录。
 */
export async function getFundsDaily(query: FundsDailyQuery): Promise<FundsDailyReport> {
  const { startDate, endDate, range } = resolveRange(query);
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  if (storeIds.length === 0) return emptyFundsDailyReport(startDate, endDate);

  const [salesRows, adjustmentRows] = await Promise.all([
    reportRepo.aggregateDailySales(range, storeIds),
    reportRepo.aggregateDailyAdjustments(range, storeIds),
  ]);

  const dailyKey = (date: string, storeId: string): string => `${date}|${storeId}`;
  const salesByKey = new Map(
    salesRows.map((row) => [
      dailyKey(row.bucket, row.storeId),
      { orderCount: row.orderCount, grossAmount: Number(row.grossAmount) },
    ]),
  );
  const adjustmentByKey = new Map(
    adjustmentRows.map((row) => [
      dailyKey(row.bucket, row.storeId),
      {
        adjustmentCount: row.adjustmentCount,
        refundAmount: Number(row.refundAmount),
        discountAmount: Number(row.discountAmount),
      },
    ]),
  );

  const allKeys = [...new Set([...salesByKey.keys(), ...adjustmentByKey.keys()])];
  const allStoreIds = [
    ...new Set([...salesRows.map((r) => r.storeId), ...adjustmentRows.map((r) => r.storeId)]),
  ];
  const storeNames = new Map(
    (await storeRepo.listByIds(allStoreIds)).map((s) => [s.id, s.name]),
  );

  const rows: FundsDailyRow[] = allKeys
    .map((key) => {
      const [date = "", storeId = ""] = key.split("|");
      const sales = salesByKey.get(key) ?? { orderCount: 0, grossAmount: 0 };
      const adjustment = adjustmentByKey.get(key) ?? {
        adjustmentCount: 0,
        refundAmount: 0,
        discountAmount: 0,
      };
      const grossAmount = money(sales.grossAmount);
      const refundAmount = money(adjustment.refundAmount);
      const discountAmount = money(adjustment.discountAmount);
      return {
        date,
        storeId,
        storeName: storeNames.get(storeId) ?? "—",
        orderCount: sales.orderCount,
        grossAmount,
        refundAmount,
        discountAmount,
        netAmount: money(grossAmount - refundAmount - discountAmount),
        adjustmentCount: adjustment.adjustmentCount,
        averageOrderAmount: sales.orderCount > 0 ? money(grossAmount / sales.orderCount) : 0,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.storeName.localeCompare(b.storeName));

  return {
    range: { startDate, endDate },
    rows,
    summary: {
      orderCount: rows.reduce((sum, r) => sum + r.orderCount, 0),
      grossAmount: money(rows.reduce((sum, r) => sum + r.grossAmount, 0)),
      refundAmount: money(rows.reduce((sum, r) => sum + r.refundAmount, 0)),
      discountAmount: money(rows.reduce((sum, r) => sum + r.discountAmount, 0)),
      netAmount: money(rows.reduce((sum, r) => sum + r.netAmount, 0)),
      adjustmentCount: rows.reduce((sum, r) => sum + r.adjustmentCount, 0),
    },
  };
}

function emptyFundsDailyDetailsReport(date: string): FundsDailyDetailsReport {
  return {
    date,
    rows: [],
    summary: {
      orderCount: 0,
      grossAmount: 0,
      refundAmount: 0,
      discountAmount: 0,
      netAmount: 0,
      adjustmentCount: 0,
    },
  };
}

/**
 * 日报依据：按同一北京自然日与门店范围，返回构成日报行的订单和售后调整。
 * 与 getFundsDaily 共用 resolveRange / resolveStoreScope，保证汇总行与依据可交叉核对。
 */
export async function getFundsDailyDetails(
  query: FundsDailyDetailsQuery,
): Promise<FundsDailyDetailsReport> {
  const { range } = resolveRange({ startDate: query.date, endDate: query.date });
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  if (storeIds.length === 0) return emptyFundsDailyDetailsReport(query.date);

  const [salesRows, adjustmentRows] = await Promise.all([
    reportRepo.listDailySalesDetails(range, storeIds),
    reportRepo.listDailyAdjustmentDetails(range, storeIds),
  ]);
  const storeNames = new Map(
    (await storeRepo.listByIds([...new Set([...salesRows, ...adjustmentRows].map((r) => r.storeId))])).map(
      (s) => [s.id, s.name],
    ),
  );

  const rows: FundsDailyDetail[] = [
    ...salesRows.map((row) => {
      const amount = money(Number(row.totalAmount));
      return {
        id: row.id,
        kind: "ORDER" as const,
        orderId: row.id,
        orderNo: row.orderNo,
        storeId: row.storeId,
        storeName: storeNames.get(row.storeId) ?? "—",
        occurredAt: toBeijingDateTime(row.createdAt),
        tableNo: row.tableNo,
        status: row.status,
        paymentMethod: row.paymentMethod as PaymentMethod | null,
        paidByName: row.paidByName,
        receivedAmount: row.receivedAmount === null ? null : money(Number(row.receivedAmount)),
        changeAmount: row.changeAmount === null ? null : money(Number(row.changeAmount)),
        amount,
        netEffect: amount,
      };
    }),
    ...adjustmentRows.map((row) => {
      const amount = money(Number(row.amount));
      return {
        id: row.id,
        kind: "ADJUSTMENT" as const,
        orderId: row.orderId,
        orderNo: row.orderNo,
        storeId: row.storeId,
        storeName: storeNames.get(row.storeId) ?? "—",
        occurredAt: toBeijingDateTime(row.createdAt),
        adjustmentType: row.type as OrderAdjustmentType,
        reason: row.reason,
        operatorName: row.operatorName,
        amount,
        netEffect: -amount,
      };
    }),
  ].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.orderNo.localeCompare(b.orderNo));

  const grossAmount = money(rows.reduce((sum, r) => sum + (r.kind === "ORDER" ? r.amount : 0), 0));
  const refundAmount = money(
    rows.reduce(
      (sum, r) =>
        sum + (r.kind === "ADJUSTMENT" && r.adjustmentType !== "DISCOUNT" ? r.amount : 0),
      0,
    ),
  );
  const discountAmount = money(
    rows.reduce(
      (sum, r) => sum + (r.kind === "ADJUSTMENT" && r.adjustmentType === "DISCOUNT" ? r.amount : 0),
      0,
    ),
  );

  return {
    date: query.date,
    rows,
    summary: {
      orderCount: salesRows.length,
      grossAmount,
      refundAmount,
      discountAmount,
      netAmount: money(grossAmount - refundAmount - discountAmount),
      adjustmentCount: adjustmentRows.length,
    },
  };
}

function emptyCostMetrics() {
  return {
    orderCount: 0,
    totalAmount: 0,
    refundAmount: 0,
    discountAmount: 0,
    netAmount: 0,
    salesCost: 0,
    wasteCost: 0,
    goodsCost: 0,
    wasteRate: 0,
    countAdjustCount: 0,
    purchaseAmount: 0,
    openingInventory: 0,
    closingInventory: 0,
    inventoryTurnoverDays: 0,
    laborCost: 0,
    staffCount: 0,
    grossProfit: 0,
    expenseAmount: 0,
    netProfit: 0,
    netProfitRate: 0,
    foodCostRate: 0,
    laborRate: 0,
    costRate: 0,
  };
}

function emptyCostReport(startDate: string, endDate: string): CostReport {
  return {
    range: { startDate, endDate },
    summary: emptyCostMetrics(),
    trend: [],
    byStore: [],
  };
}

/** 成本率：百分比数值，45.67 表示 45.67%；净额为 0 时不除零。 */
const costRateOf = (cost: number, net: number): number => (net > 0 ? money((cost / net) * 100) : 0);

/**
 * 成本分析：店外管理端只读。
 * 食材成本来自 API 内收款/退菜业务事件写入的库存流水，人员成本来自在职员工月薪；
 * 五个操作面之间不直连，本页只消费 API 聚合结果，不在前端拼成本。
 */
export async function getCostReport(query: CostReportQuery): Promise<CostReport> {
  const { startDate, endDate, range } = resolveRange(query);
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  if (storeIds.length === 0) return emptyCostReport(startDate, endDate);

  const [
    salesRows,
    adjustmentRows,
    costRows,
    laborRows,
    costTrendRows,
    dailySalesRows,
    dailyAdjustmentRows,
    purchaseRows,
    openingRows,
    closingRows,
    expenseRows,
  ] = await Promise.all([
    reportRepo.aggregateByStore(range, storeIds),
    adjustmentRepo.aggregateByStore(range, storeIds),
    reportRepo.aggregateCost(range, storeIds),
    reportRepo.aggregateLabor(storeIds),
    reportRepo.aggregateCostTrend(range, storeIds),
    reportRepo.aggregateDailySales(range, storeIds),
    reportRepo.aggregateDailyAdjustments(range, storeIds),
    reportRepo.aggregatePurchases(range, storeIds),
    reportRepo.inventoryValueAt(range.start, storeIds),
    reportRepo.inventoryValueAt(range.endExclusive, storeIds),
    // 期间费用按「费用归属日」落区间（date 列与 YYYY-MM-DD 字符串同口径），直接归属门店不做分摊
    expenseRepo.sumByStore({ from: startDate, to: endDate, storeIds }),
  ]);

  const allStoreIds = [
    ...new Set([
      ...salesRows.map((r) => r.storeId),
      ...adjustmentRows.map((r) => r.storeId),
      ...costRows.map((r) => r.storeId),
      ...laborRows.map((r) => r.storeId),
      ...purchaseRows.map((r) => r.storeId),
      ...openingRows.map((r) => r.storeId),
      ...closingRows.map((r) => r.storeId),
      ...expenseRows.map((r) => r.storeId),
    ]),
  ];
  const storeNames = new Map((await storeRepo.listByIds(allStoreIds)).map((s) => [s.id, s.name]));
  // 食材成本两段：销售耗用（以销定耗）+ 盘盈亏（损耗）。两段都来自库存流水，不 JOIN 实时主数据。
  const salesCostByStore = new Map(costRows.map((r) => [r.storeId, money(Number(r.salesCost))]));
  const wasteCostByStore = new Map(costRows.map((r) => [r.storeId, money(Number(r.wasteCost))]));
  const countAdjustByStore = new Map(costRows.map((r) => [r.storeId, Number(r.countAdjustCount)]));
  const purchaseByStore = new Map(purchaseRows.map((r) => [r.storeId, money(Number(r.purchaseAmount))]));
  const openingByStore = new Map(openingRows.map((r) => [r.storeId, money(Number(r.value))]));
  const closingByStore = new Map(closingRows.map((r) => [r.storeId, money(Number(r.value))]));
  const expenseByStore = new Map(expenseRows.map((r) => [r.storeId, money(Number(r.amount))]));
  // 人员成本按「月薪 ÷ 30 × 区间天数」折算：月薪是包月固定支出，短区间必须摊薄，
  // 否则查一天就等于整月工资（曾出现单日成本率 6000%）；长区间按天数等比累计，等于多个月的工资。
  const dayCount = Math.max(
    1,
    Math.round(
      (new Date(`${endDate}T00:00:00.000${REPORT_TZ}`).getTime() -
        new Date(`${startDate}T00:00:00.000${REPORT_TZ}`).getTime()) /
        DAY_MS,
    ) + 1,
  );
  const laborPerDayByStore = new Map(
    laborRows.map((r) => [r.storeId, money(Number(r.laborCost) / COST_DAYS_PER_MONTH)]),
  );
  const staffByStore = new Map(laborRows.map((r) => [r.storeId, Number(r.staffCount)]));
  const laborByStore = new Map(
    [...laborPerDayByStore].map(([storeId, perDay]) => [storeId, money(perDay * dayCount)]),
  );
  const monthlyLaborTotal = laborRows.reduce((sum, r) => sum + Number(r.laborCost), 0);
  // 库存周转天数 = 期末库存 ÷ 日均耗用（食材成本 ≤ 0 时不计算，记 0 由前端显示「—」）
  const turnoverDaysOf = (closing: number, goodsCost: number): number =>
    goodsCost > 0 ? Math.round((closing / (goodsCost / dayCount)) * 10) / 10 : 0;

  const byStore = allStoreIds.map((storeId) => {
    const sales = salesRows.find((r) => r.storeId === storeId);
    const adjustment = adjustmentRows.find((r) => r.storeId === storeId);
    const totalAmount = money(Number(sales?.totalAmount ?? 0));
    const refundAmount = money(Number(adjustment?.refundAmount ?? 0));
    const discountAmount = money(Number(adjustment?.discountAmount ?? 0));
    const netAmount = money(totalAmount - refundAmount - discountAmount);
    const salesCost = salesCostByStore.get(storeId) ?? 0;
    const wasteCost = wasteCostByStore.get(storeId) ?? 0;
    // 实际耗用 = 销售耗用 + 盘盈亏（盘亏正、盘盈负），与「期初 + 采购 − 期末」对账
    const goodsCost = money(salesCost + wasteCost);
    const purchaseAmount = purchaseByStore.get(storeId) ?? 0;
    const openingInventory = openingByStore.get(storeId) ?? 0;
    const closingInventory = closingByStore.get(storeId) ?? 0;
    const laborCost = laborByStore.get(storeId) ?? 0;
    const expenseAmount = expenseByStore.get(storeId) ?? 0;
    const grossProfit = money(netAmount - goodsCost - laborCost);
    const netProfit = money(grossProfit - expenseAmount);
    return {
      storeId,
      storeName: storeNames.get(storeId) ?? "—",
      orderCount: sales?.orderCount ?? 0,
      totalAmount,
      refundAmount,
      discountAmount,
      netAmount,
      salesCost,
      wasteCost,
      goodsCost,
      wasteRate: costRateOf(wasteCost, netAmount),
      countAdjustCount: countAdjustByStore.get(storeId) ?? 0,
      purchaseAmount,
      openingInventory,
      closingInventory,
      inventoryTurnoverDays: turnoverDaysOf(closingInventory, goodsCost),
      staffCount: staffByStore.get(storeId) ?? 0,
      laborCost,
      grossProfit,
      expenseAmount,
      netProfit,
      netProfitRate: costRateOf(netProfit, netAmount),
      foodCostRate: costRateOf(goodsCost, netAmount),
      laborRate: costRateOf(laborCost, netAmount),
      costRate: costRateOf(goodsCost + laborCost, netAmount),
    };
  });

  // 趋势按北京自然日，只画有销售/调整/耗料的日子；每天的人员成本固定为「月薪合计 ÷ 30」，
  // 与 summary 的按天折算同一口径（旧实现 trend 用区间均摊、summary 不折算，两处对不上）。
  const salesByBucket = new Map<string, number>();
  for (const row of dailySalesRows) {
    salesByBucket.set(row.bucket, (salesByBucket.get(row.bucket) ?? 0) + Number(row.grossAmount));
  }
  const adjByBucket = new Map<string, number>();
  for (const row of dailyAdjustmentRows) {
    adjByBucket.set(
      row.bucket,
      (adjByBucket.get(row.bucket) ?? 0) + Number(row.refundAmount) + Number(row.discountAmount),
    );
  }
  const goodsByBucket = new Map(costTrendRows.map((r) => [r.bucket, Number(r.goodsCost)]));
  const buckets = [
    ...new Set([...salesByBucket.keys(), ...adjByBucket.keys(), ...goodsByBucket.keys()]),
  ].sort();
  // 一个自然日的人员成本 = 月薪合计 ÷ 30（与 summary 的按天折算同一口径，趋势逐日相加即等于汇总）
  const laborPerDay = money(monthlyLaborTotal / COST_DAYS_PER_MONTH);
  const trend: CostTrendPoint[] = buckets.map((bucket) => {
    const netAmount = money((salesByBucket.get(bucket) ?? 0) - (adjByBucket.get(bucket) ?? 0));
    const goodsCost = money(goodsByBucket.get(bucket) ?? 0);
    return {
      label: bucket,
      netAmount,
      goodsCost,
      laborCost: laborPerDay,
      grossProfit: money(netAmount - goodsCost - laborPerDay),
    };
  });

  const totalAmount = money(byStore.reduce((s, r) => s + r.totalAmount, 0));
  const refundAmount = money(byStore.reduce((s, r) => s + r.refundAmount, 0));
  const discountAmount = money(byStore.reduce((s, r) => s + r.discountAmount, 0));
  const netAmount = money(byStore.reduce((s, r) => s + r.netAmount, 0));
  const salesCost = money(byStore.reduce((s, r) => s + r.salesCost, 0));
  const wasteCost = money(byStore.reduce((s, r) => s + r.wasteCost, 0));
  const goodsCost = money(byStore.reduce((s, r) => s + r.goodsCost, 0));
  const purchaseAmount = money(byStore.reduce((s, r) => s + r.purchaseAmount, 0));
  const openingInventory = money(byStore.reduce((s, r) => s + r.openingInventory, 0));
  const closingInventory = money(byStore.reduce((s, r) => s + r.closingInventory, 0));
  const laborCost = money(byStore.reduce((s, r) => s + r.laborCost, 0));
  const expenseAmount = money(byStore.reduce((s, r) => s + r.expenseAmount, 0));
  const grossProfit = money(netAmount - goodsCost - laborCost);
  const netProfit = money(grossProfit - expenseAmount);

  return {
    range: { startDate, endDate },
    summary: {
      orderCount: byStore.reduce((s, r) => s + r.orderCount, 0),
      totalAmount,
      refundAmount,
      discountAmount,
      netAmount,
      salesCost,
      wasteCost,
      goodsCost,
      wasteRate: costRateOf(wasteCost, netAmount),
      countAdjustCount: byStore.reduce((sum, r) => sum + r.countAdjustCount, 0),
      purchaseAmount,
      openingInventory,
      closingInventory,
      inventoryTurnoverDays: turnoverDaysOf(closingInventory, goodsCost),
      laborCost,
      staffCount: byStore.reduce((sum, r) => sum + r.staffCount, 0),
      grossProfit,
      expenseAmount,
      netProfit,
      netProfitRate: costRateOf(netProfit, netAmount),
      foodCostRate: costRateOf(goodsCost, netAmount),
      laborRate: costRateOf(laborCost, netAmount),
      costRate: costRateOf(goodsCost + laborCost, netAmount),
    },
    trend,
    byStore,
  };
}

/** 自然月范围：YYYY-MM → 该月首日 ~ 末日（北京自然日，报表按日期字符串比较）。 */
function monthRange(month: string): { startDate: string; endDate: string } {
  const [y, m] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  return { startDate: `${month}-01`, endDate: `${month}-${String(lastDay).padStart(2, "0")}` };
}

/** 本月时间进度（%）：已过天数 ÷ 本月天数；未来月份 0，已结束 100。用来判断「达成率是否落后」。 */
function monthProgressPct(startDate: string, endDate: string): number {
  const today = toISODate(new Date());
  if (today < startDate) return 0;
  if (today >= endDate) return 100;
  const total = new Date(`${endDate}T00:00:00Z`).getUTCDate();
  const elapsed = new Date(`${today}T00:00:00Z`).getUTCDate();
  return Math.round((elapsed / total) * 1000) / 10;
}

const pct1 = (n: number): number => Math.round((n + Number.EPSILON) * 10) / 10;

/**
 * 经营总览：一个自然月内「门店 × 指标」一表看全 + 目标达成 + 异常提示。
 * 数字全部复用成本分析（同口径），目标只做对比展示、不改任何财务数字。
 */
export async function getOverviewReport(query: OverviewQuery): Promise<OverviewReport> {
  const full = monthRange(query.month);
  const startDate = full.startDate;
  // 本月还没走完：实际数只算到今天（月薪按已过天数折算），否则拿整月 31 天的人工成本去比 26 天的营收，
  // 当月净利会被系统性地算低；目标仍按整月对比，用「时间进度」衡量达成是否落后。
  const today = toISODate(new Date());
  const endDate = today <= full.startDate ? full.startDate : today < full.endDate ? today : full.endDate;
  const cost = await getCostReport({ startDate, endDate });
  const scope = await resolveStoreScope();
  const targets = (await targetRepo.listByMonth(query.month, scope.storeIds)).map((t) =>
    toStoreTarget(t, t.storeName),
  );
  const targetByStore = new Map<string, StoreTarget>(targets.map((t) => [t.storeId, t]));
  // 时间进度按「整月」算（不是按已取数的区间）：endDate 已被截到今天，拿它算会永远是 100%
  const progress = monthProgressPct(startDate, full.endDate);
  // 设了目标但当月没有经营数据的店也要出现在总览里（否则「设了目标却没卖」看不见）
  const costByStore = new Map(cost.byStore.map((s) => [s.storeId, s]));
  const mergedStores: CostStore[] = [
    ...cost.byStore,
    ...targets
      .filter((t) => !costByStore.has(t.storeId))
      .map((t) => ({
        storeId: t.storeId,
        storeName: t.storeName,
        ...emptyCostMetrics(),
      })),
  ];

  const stores: OverviewStore[] = mergedStores.map((s) => {
    const target = targetByStore.get(s.storeId) ?? null;
    const revenueAchievementPct =
      target && target.revenueTarget > 0
        ? pct1((s.netAmount / target.revenueTarget) * 100)
        : null;
    const netProfitAchievementPct =
      target && target.netProfitTarget !== null && target.netProfitTarget !== 0
        ? pct1((s.netProfit / target.netProfitTarget) * 100)
        : null;
    const foodCostRateOnTarget =
      target && target.foodCostRateTarget !== null && s.netAmount > 0
        ? s.foodCostRate <= target.foodCostRateTarget
        : null;
    const laborRateOnTarget =
      target && target.laborRateTarget !== null && s.netAmount > 0
        ? s.laborRate <= target.laborRateTarget
        : null;
    const alerts = buildOverviewAlerts({
      store: s,
      target,
      progress,
      revenueAchievementPct,
      netProfitAchievementPct,
      foodCostRateOnTarget,
      laborRateOnTarget,
    });
    return {
      ...s,
      target,
      revenueAchievementPct,
      netProfitAchievementPct,
      foodCostRateOnTarget,
      laborRateOnTarget,
      alerts,
    };
  });

  const targeted = stores.filter((s) => s.target !== null);
  const revenueTargetSum = targeted.reduce((sum, s) => sum + (s.target?.revenueTarget ?? 0), 0);
  const netProfitTargetSum = targeted.reduce(
    (sum, s) => sum + (s.target?.netProfitTarget ?? 0),
    0,
  );
  const hasNetProfitTarget = targeted.some((s) => s.target?.netProfitTarget !== null && s.target !== null);
  const targetSummary: OverviewTargetSummary = {
    configuredStores: targeted.length,
    revenueTarget: targeted.length > 0 ? money(revenueTargetSum) : null,
    revenueAchievementPct:
      revenueTargetSum > 0
        ? pct1((targeted.reduce((sum, s) => sum + s.netAmount, 0) / revenueTargetSum) * 100)
        : null,
    netProfitTarget: hasNetProfitTarget ? money(netProfitTargetSum) : null,
    netProfitAchievementPct:
      hasNetProfitTarget && netProfitTargetSum !== 0
        ? pct1((targeted.reduce((sum, s) => sum + s.netProfit, 0) / netProfitTargetSum) * 100)
        : null,
    foodCostRateOverStores: targeted.filter((s) => s.foodCostRateOnTarget === false).length,
    laborRateOverStores: targeted.filter((s) => s.laborRateOnTarget === false).length,
  };

  return {
    month: query.month,
    range: { startDate, endDate },
    monthProgressPct: progress,
    summary: cost.summary,
    targetSummary,
    stores,
  };
}

function buildOverviewAlerts(input: {
  store: CostStore;
  target: StoreTarget | null;
  progress: number;
  revenueAchievementPct: number | null;
  netProfitAchievementPct: number | null;
  foodCostRateOnTarget: boolean | null;
  laborRateOnTarget: boolean | null;
}): OverviewAlert[] {
  const { store: s, target, progress } = input;
  const alerts: OverviewAlert[] = [];
  if (!target) {
    alerts.push({ code: "NO_TARGET", severity: "info", text: "未设本月目标" });
  } else {
    if (
      input.revenueAchievementPct !== null &&
      progress > 0 &&
      progress < 100 &&
      input.revenueAchievementPct + 1 < progress
    ) {
      const gap = pct1(progress - input.revenueAchievementPct);
      alerts.push({
        code: "REVENUE_BEHIND",
        severity: "warn",
        text: `营收达成 ${input.revenueAchievementPct}%，落后时间进度 ${gap}pp`,
      });
    }
    if (
      target.netProfitTarget !== null &&
      target.netProfitTarget > 0 &&
      input.netProfitAchievementPct !== null &&
      progress > 0 &&
      progress < 100 &&
      input.netProfitAchievementPct + 1 < progress
    ) {
      const gap = pct1(progress - input.netProfitAchievementPct);
      alerts.push({
        code: "NET_PROFIT_BEHIND",
        severity: "warn",
        text: `净利达成 ${input.netProfitAchievementPct}%，落后时间进度 ${gap}pp`,
      });
    }
    if (target.foodCostRateTarget !== null && input.foodCostRateOnTarget === false) {
      const diff = pct1(s.foodCostRate - target.foodCostRateTarget);
      alerts.push({
        code: "FOOD_RATE_OVER",
        severity: "warn",
        text: `食材率 ${s.foodCostRate}% 超目标 ${target.foodCostRateTarget}%（+${diff}pp）`,
      });
    }
    if (target.laborRateTarget !== null && input.laborRateOnTarget === false) {
      const diff = pct1(s.laborRate - target.laborRateTarget);
      alerts.push({
        code: "LABOR_RATE_OVER",
        severity: "warn",
        text: `人工率 ${s.laborRate}% 超目标 ${target.laborRateTarget}%（+${diff}pp）`,
      });
    }
  }
  if (s.netAmount > 0 && s.netProfit < 0) {
    alerts.push({ code: "NET_LOSS", severity: "warn", text: `本月净利润为负 ¥${s.netProfit.toFixed(2)}` });
  }
  if (s.netAmount > 0 && s.countAdjustCount === 0) {
    alerts.push({
      code: "NOT_COUNTED",
      severity: "info",
      text: "本月未盘过盘，损耗未计（损耗率显示「未盘点」）",
    });
  }
  return alerts;
}

/** 近 N 个北京自然日的日期列表（含 endDate，升序）。 */
function trendDates(endDate: string, days: number): string[] {
  const endMs = Date.parse(`${endDate}T00:00:00.000Z`);
  return Array.from({ length: days }, (_, i) =>
    new Date(endMs - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10),
  );
}

/**
 * 经营总览 · 门店 × 日趋势：近 7/14/30 天各店每日营业额与订单数。
 * 口径复用资金日报的按日聚合（已收款订单 + 北京自然日 + total_amount），只读、不新增表。
 * 可见范围内没有经营数据的门店也补零行，方便老板看「哪家店某天没开张」。
 */
export async function getOverviewDailyTrend(
  query: OverviewDailyTrendQuery,
): Promise<OverviewDailyTrend> {
  const days = query.days ?? 7;
  const endDate = query.endDate ?? toISODate(new Date());
  const dates = trendDates(endDate, days);
  const startDate = dates[0]!;
  const start = new Date(`${startDate}T00:00:00.000${REPORT_TZ}`);
  const endExclusive = new Date(new Date(`${endDate}T00:00:00.000${REPORT_TZ}`).getTime() + DAY_MS);
  const scope = await resolveStoreScope();
  const visibleStores = (await storeRepo.listByIds(scope.storeIds)).filter((s) => s.status === "ACTIVE");
  if (visibleStores.length === 0) {
    const zeros: OverviewDailyTrendCell[] = dates.map((date) => ({ date, amount: 0, orderCount: 0 }));
    return { days, endDate, dates, stores: [], dailyTotals: zeros };
  }
  const storeIds = visibleStores.map((s) => s.id);
  const rows = await reportRepo.aggregateDailySales({ start, endExclusive }, storeIds);
  const byKey = new Map<string, { amount: number; orderCount: number }>();
  for (const row of rows) {
    byKey.set(`${row.storeId}|${row.bucket}`, {
      amount: money(Number(row.grossAmount)),
      orderCount: row.orderCount,
    });
  }
  const dailyTotals: OverviewDailyTrendCell[] = dates.map((date) => {
    let amount = 0;
    let orderCount = 0;
    for (const store of visibleStores) {
      const hit = byKey.get(`${store.id}|${date}`);
      if (hit) {
        amount += hit.amount;
        orderCount += hit.orderCount;
      }
    }
    return { date, amount: money(amount), orderCount };
  });
  const stores = visibleStores.map((store) => {
    const cells: OverviewDailyTrendCell[] = dates.map((date) => {
      const hit = byKey.get(`${store.id}|${date}`);
      return { date, amount: hit?.amount ?? 0, orderCount: hit?.orderCount ?? 0 };
    });
    return {
      storeId: store.id,
      storeName: store.name,
      totalAmount: money(cells.reduce((sum, c) => sum + c.amount, 0)),
      orderCount: cells.reduce((sum, c) => sum + c.orderCount, 0),
      cells,
    };
  });
  return { days, endDate, dates, stores, dailyTotals };
}

/**
 * 销售报表 · 时段分布：与销售报表同区间/同门店/同营收口径，按北京时间下单小时聚合。
 * 固定三段（午市 11–14、晚市 17–21、其他），不新增粒度、不改快照。
 */
export async function getSalesByHour(query: SalesByHourQuery): Promise<SalesByHourReport> {
  const { startDate, endDate, range } = resolveRange(query);
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  const raw = storeIds.length === 0 ? [] : await reportRepo.aggregateByHour(range, storeIds);
  const byHour = new Map(raw.map((r) => [r.hour, r]));
  const hours = Array.from({ length: 24 }, (_, hour) => {
    const hit = byHour.get(hour);
    return {
      hour,
      orderCount: hit?.orderCount ?? 0,
      totalAmount: money(Number(hit?.totalAmount ?? 0)),
    };
  });
  const grandTotal = money(hours.reduce((sum, h) => sum + h.totalAmount, 0));
  const periods: SalesByHourPeriod[] = MEAL_PERIODS.map((p) => {
    const matched =
      p.key === "OTHER"
        ? hours.filter((h) =>
            !MEAL_PERIODS.some(
              (x) => x.key !== "OTHER" && h.hour >= x.startHour && h.hour < x.endHourExclusive,
            ),
          )
        : hours.filter((h) => h.hour >= p.startHour && h.hour < p.endHourExclusive);
    const totalAmount = money(matched.reduce((sum, h) => sum + h.totalAmount, 0));
    const orderCount = matched.reduce((sum, h) => sum + h.orderCount, 0);
    return {
      key: p.key,
      label: p.label,
      range: p.range,
      orderCount,
      totalAmount,
      sharePct: grandTotal > 0 ? Math.round((totalAmount / grandTotal) * 1000) / 10 : 0,
    };
  });
  return { range: { startDate, endDate }, hours, periods };
}

/**
 * 总部待办 · 近 N 日风控提醒：反结次数 + 退菜/售后金额（只读聚合，只提醒不拦截）。
 * - 反结：settlement_events.action = UNLOCK，近 N 天按创建时间；
 * - 退菜：未收款单划菜 order_items.voided_at + voided_amount；
 * - 售后：order_adjustments.created_at + amount（退款/退菜/折扣）；
 * 按当前数据范围内的营业中门店汇总，无数据返回全零。
 */
export async function getHqRiskSummary(query: HqRiskSummaryQuery): Promise<HqRiskSummary> {
  const days = query.days ?? 7;
  const endDate = toISODate(new Date());
  const dates = trendDates(endDate, days);
  const startDate = dates[0]!;
  const start = new Date(`${startDate}T00:00:00.000${REPORT_TZ}`);
  const endExclusive = new Date(new Date(`${endDate}T00:00:00.000${REPORT_TZ}`).getTime() + DAY_MS);
  const scope = await resolveStoreScope();
  const visibleStores = (await storeRepo.listByIds(scope.storeIds)).filter((s) => s.status === "ACTIVE");
  if (visibleStores.length === 0) {
    return {
      days, startDate, endDate,
      unlockCount: 0, unlockStores: [],
      refundAmount: 0, refundCount: 0, refundStores: [],
    };
  }
  const storeIds = visibleStores.map((s) => s.id);
  const nameById = new Map(visibleStores.map((s) => [s.id, s.name]));
  const [unlockRows, voidRows, adjustmentRows] = await Promise.all([
    reportRepo.aggregateUnlockByStore({ start, endExclusive }, storeIds),
    reportRepo.aggregateVoidByStore({ start, endExclusive }, storeIds),
    reportRepo.aggregateAdjustmentAmountByStore({ start, endExclusive }, storeIds),
  ]);
  const unlockStores: HqRiskUnlockStore[] = unlockRows
    .filter((r) => r.count > 0)
    .map((r) => ({ storeId: r.storeId, storeName: nameById.get(r.storeId) ?? "—", count: r.count }))
    .sort((a, b) => b.count - a.count);
  const refundMap = new Map<string, { amount: number; count: number }>();
  const addRefund = (storeId: string, amount: number, count: number) => {
    const cur = refundMap.get(storeId) ?? { amount: 0, count: 0 };
    refundMap.set(storeId, { amount: cur.amount + amount, count: cur.count + count });
  };
  for (const r of voidRows) addRefund(r.storeId, Number(r.amount), r.count);
  for (const r of adjustmentRows) addRefund(r.storeId, Number(r.amount), r.count);
  const refundStores: HqRiskRefundStore[] = [...refundMap.entries()]
    .map(([storeId, v]) => ({
      storeId,
      storeName: nameById.get(storeId) ?? "—",
      amount: money(v.amount),
      count: v.count,
    }))
    .filter((r) => r.amount > 0 || r.count > 0)
    .sort((a, b) => b.amount - a.amount);
  return {
    days, startDate, endDate,
    unlockCount: unlockStores.reduce((sum, s) => sum + s.count, 0),
    unlockStores,
    refundAmount: money(refundStores.reduce((sum, s) => sum + s.amount, 0)),
    refundCount: refundStores.reduce((sum, s) => sum + s.count, 0),
    refundStores,
  };
}
