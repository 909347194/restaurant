/**
 * 销售报表业务逻辑：复用 resolveStoreScope 统一解析数据范围——
 * 财务/超管跨店，门店管理层（店长/经理/厨师长/副厨师长）按组织子树锁定本店。
 *  revenue 只算已收款订单；商品排行读订单行快照，不随商品改名变化。
 * 设计见 docs/design/2026-12-19-财务跨店报表设计.md。
 */
import type { SalesGranularity, SalesReport, SalesReportQuery } from "@restaurant/shared";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { adjustmentRepo } from "../order/order-adjustment.repo.js";
import { storeRepo } from "../store/store.repo.js";
import { reportRepo, type SalesReportRange } from "./report.repo.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** 中国餐饮按北京自然日对账：固定 +08:00 切分，避免 UTC 切分把 00:00-08:00 的营收算到前一天。 */
const REPORT_TZ = "+08:00";
const money = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const weight = (n: number): number => Math.round((n + Number.EPSILON) * 1000) / 1000;
/** 默认日期同样按北京自然日取，与区间切分口径一致。 */
const toISODate = (d: Date): string =>
  new Date(d.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);

/** 解析日期范围：YYYY-MM-DD 两端都包含（内部用次日零点作排他上界）；缺省近 30 天含今天。 */
function resolveRange(query: SalesReportQuery): {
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

  const [byStoreRows, trendRows, orderIds, adjustmentRows] = await Promise.all([
    reportRepo.aggregateByStore(range, storeIds),
    reportRepo.aggregateTrend(range, storeIds, granularity),
    reportRepo.listOrderIds(range, storeIds),
    adjustmentRepo.aggregateByStore(range, storeIds),
  ]);
  const byGoodsRows = await reportRepo.aggregateByGoods(orderIds);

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
