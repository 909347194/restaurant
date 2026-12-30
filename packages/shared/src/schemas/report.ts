import { z } from "zod";
import { PAYMENT_METHODS } from "../constants/order.js";
import { ORDER_ADJUSTMENT_TYPES } from "../constants/order-adjustment.js";
import { storeTargetSchema } from "./target.js";

/**
 * 真实日历日校验：正则先挡格式，回读再挡 2026-02-30 这类被 JS 自动规整的伪日期。
 * 报表、日报和日报依据共用，避免一处严一处松。
 */
const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式须为 YYYY-MM-DD")
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, "日期不存在");

const MAX_REPORT_SPAN_DAYS = 366;
/** 跨度校验：日期若已被字段级判非法（NaN），此处放行，避免同一输入报两个错。 */
function withinMaxSpan(start?: string, end?: string): boolean {
  if (!start || !end) return true;
  const days =
    (Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86_400_000;
  return !Number.isFinite(days) || days <= MAX_REPORT_SPAN_DAYS;
}

/** 趋势粒度：日 / 月 / 年，对应前端折线图与日/月/年销售额诉求 */
export const SALES_GRANULARITIES = ["DAY", "MONTH", "YEAR"] as const;
export type SalesGranularity = (typeof SALES_GRANULARITIES)[number];

/** 销售报表查询：日期为真实日历日，缺省由后端默认近 30 天 */
export const salesReportQuerySchema = z
  .object({
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
    granularity: z.enum(SALES_GRANULARITIES).optional(),
  })
  .refine((v) => !v.startDate || !v.endDate || v.startDate <= v.endDate, {
    message: "开始日期不能晚于结束日期",
    path: ["startDate"],
  })
  .refine((v) => withinMaxSpan(v.startDate, v.endDate), {
    message: `查询区间不能超过 ${MAX_REPORT_SPAN_DAYS} 天`,
    path: ["endDate"],
  });
export type SalesReportQuery = z.infer<typeof salesReportQuerySchema>;

export const storeSalesSchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  orderCount: z.number().int(),
  /** 原始销售额：已收款订单金额，历史口径不变 */
  totalAmount: z.number(),
  /** 退款 + 退菜金额（按登记时间计入） */
  refundAmount: z.number(),
  /** 折扣金额（按登记时间计入） */
  discountAmount: z.number(),
  /** 净销售额 = totalAmount - refundAmount - discountAmount */
  netAmount: z.number(),
});
export type StoreSales = z.infer<typeof storeSalesSchema>;

export const goodsSalesSchema = z.object({
  goodsName: z.string(),
  unit: z.string(),
  quantity: z.number().int(),
  weight: z.number(),
  lineAmount: z.number(),
});
export type GoodsSales = z.infer<typeof goodsSalesSchema>;

/** 趋势点：label 为日(YYYY-MM-DD)/月(YYYY-MM)/年(YYYY)，供折线图 X 轴 */
export const salesTrendPointSchema = z.object({
  label: z.string(),
  orderCount: z.number().int(),
  totalAmount: z.number(),
});
export type SalesTrendPoint = z.infer<typeof salesTrendPointSchema>;

/** 销售报表输出：汇总 + 趋势 + 门店对比 + 商品排行（商品名取订单快照） */
export const salesReportSchema = z.object({
  range: z.object({ startDate: z.string(), endDate: z.string() }),
  granularity: z.enum(SALES_GRANULARITIES),
  summary: z.object({
    orderCount: z.number().int(),
    /** 原始销售额，历史口径不变 */
    totalAmount: z.number(),
    averageOrderAmount: z.number(),
    /** 退款 + 退菜 */
    refundAmount: z.number(),
    /** 折扣 */
    discountAmount: z.number(),
    /** 净销售额 */
    netAmount: z.number(),
  }),
  trend: z.array(salesTrendPointSchema),
  byStore: z.array(storeSalesSchema),
  byGoods: z.array(goodsSalesSchema),
});
export type SalesReport = z.infer<typeof salesReportSchema>;

/** 时段划分（固定三段，按北京时间下单小时；后续需要改时段再配置化）。 */
export const MEAL_PERIODS = [
  { key: "LUNCH", label: "午市", range: "11:00–14:00", startHour: 11, endHourExclusive: 14 },
  { key: "DINNER", label: "晚市", range: "17:00–21:00", startHour: 17, endHourExclusive: 21 },
  { key: "OTHER", label: "其他", range: "其余时段", startHour: 0, endHourExclusive: 24 },
] as const;
export type MealPeriodKey = (typeof MEAL_PERIODS)[number]["key"];

/** 销售报表·时段分布查询：与销售报表同区间/同门店筛选，不分粒度（固定按小时）。 */
export const salesByHourQuerySchema = salesReportQuerySchema;
export type SalesByHourQuery = SalesReportQuery;

export const salesByHourPointSchema = z.object({
  hour: z.number().int().min(0).max(23),
  orderCount: z.number().int(),
  totalAmount: z.number(),
});
export type SalesByHourPoint = z.infer<typeof salesByHourPointSchema>;

export const salesByHourPeriodSchema = z.object({
  key: z.enum(["LUNCH", "DINNER", "OTHER"]),
  label: z.string(),
  range: z.string(),
  orderCount: z.number().int(),
  totalAmount: z.number(),
  /** 占全部时段营业额比（%），保留 1 位；总营业额为 0 时为 0 */
  sharePct: z.number(),
});
export type SalesByHourPeriod = z.infer<typeof salesByHourPeriodSchema>;

export const salesByHourReportSchema = z.object({
  range: z.object({ startDate: z.string(), endDate: z.string() }),
  /** 0–23 共 24 项，无订单的小时补 0 */
  hours: z.array(salesByHourPointSchema),
  periods: z.array(salesByHourPeriodSchema),
});
export type SalesByHourReport = z.infer<typeof salesByHourReportSchema>;

/** 资金日报查询：按北京自然日，缺省今天；不提供粒度，日报固定按日聚合。 */
export const fundsDailyQuerySchema = z
  .object({
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  })
  .refine((v) => !v.startDate || !v.endDate || v.startDate <= v.endDate, {
    message: "开始日期不能晚于结束日期",
    path: ["startDate"],
  })
  .refine((v) => withinMaxSpan(v.startDate, v.endDate), {
    message: `查询区间不能超过 ${MAX_REPORT_SPAN_DAYS} 天`,
    path: ["endDate"],
  });
export type FundsDailyQuery = z.infer<typeof fundsDailyQuerySchema>;

/** 资金日报明细：日期 × 门店；金额均来自订单与售后调整记录。 */
export const fundsDailyRowSchema = z.object({
  date: z.string(),
  storeId: z.string(),
  storeName: z.string(),
  orderCount: z.number().int(),
  grossAmount: z.number(),
  refundAmount: z.number(),
  discountAmount: z.number(),
  netAmount: z.number(),
  adjustmentCount: z.number().int(),
  averageOrderAmount: z.number(),
});
export type FundsDailyRow = z.infer<typeof fundsDailyRowSchema>;

/** 资金日报输出：明细 + 区间合计；门店汇总由前端按 rows 聚合，避免契约冗余。 */
export const fundsDailyReportSchema = z.object({
  range: z.object({ startDate: z.string(), endDate: z.string() }),
  rows: z.array(fundsDailyRowSchema),
  summary: z.object({
    orderCount: z.number().int(),
    grossAmount: z.number(),
    refundAmount: z.number(),
    discountAmount: z.number(),
    netAmount: z.number(),
    adjustmentCount: z.number().int(),
  }),
});
export type FundsDailyReport = z.infer<typeof fundsDailyReportSchema>;

/** 日报依据查询：date 为真实北京自然日，storeId 受后端数据范围约束。 */
export const fundsDailyDetailsQuerySchema = z.object({
  date: isoDateSchema,
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
});
export type FundsDailyDetailsQuery = z.infer<typeof fundsDailyDetailsQuerySchema>;

/** 日报依据行：一条销售订单或一笔售后调整；amount 为正数，netEffect 带资金方向。 */
export const fundsDailyDetailSchema = z.object({
  id: z.string(),
  kind: z.enum(["ORDER", "ADJUSTMENT"]),
  orderId: z.string(),
  orderNo: z.string(),
  storeId: z.string(),
  storeName: z.string(),
  /** 北京时间 YYYY-MM-DD HH:mm，按日报归日时间字段格式化 */
  occurredAt: z.string(),
  tableNo: z.string().nullable().optional(),
  status: z.string().optional(),
  adjustmentType: z.enum(ORDER_ADJUSTMENT_TYPES).optional(),
  reason: z.string().optional(),
  operatorName: z.string().optional(),
  /** 收款审计：仅 ORDER 类依据有值；历史已收款订单可能为空 */
  paymentMethod: z.enum(PAYMENT_METHODS).nullable().optional(),
  paidByName: z.string().nullable().optional(),
  receivedAmount: z.number().nullable().optional(),
  changeAmount: z.number().nullable().optional(),
  amount: z.number(),
  netEffect: z.number(),
});
export type FundsDailyDetail = z.infer<typeof fundsDailyDetailSchema>;

/** 日报依据输出：明细 + 同日同店汇总，供前端核对日报行。 */
export const fundsDailyDetailsReportSchema = z.object({
  date: z.string(),
  rows: z.array(fundsDailyDetailSchema),
  summary: z.object({
    orderCount: z.number().int(),
    grossAmount: z.number(),
    refundAmount: z.number(),
    discountAmount: z.number(),
    netAmount: z.number(),
    adjustmentCount: z.number().int(),
  }),
});
export type FundsDailyDetailsReport = z.infer<typeof fundsDailyDetailsReportSchema>;

/**
 * 薪资核算：在职员工月薪按门店汇总（真实数据）。
 * 银行卡等敏感字段不在报表内展示，避免财务报表扩散敏感信息。
 */
export const payrollEmployeeSchema = z.object({
  employeeId: z.string(),
  employeeNo: z.string(),
  name: z.string(),
  storeId: z.string().nullable(),
  storeName: z.string(),
  monthlySalary: z.number(),
});
export type PayrollEmployee = z.infer<typeof payrollEmployeeSchema>;

export const payrollStoreSchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  employeeCount: z.number().int(),
  monthlySalaryTotal: z.number(),
});
export type PayrollStore = z.infer<typeof payrollStoreSchema>;

export const payrollReportSchema = z.object({
  totalEmployees: z.number().int(),
  totalMonthlySalary: z.number(),
  byStore: z.array(payrollStoreSchema),
  employees: z.array(payrollEmployeeSchema),
});
export type PayrollReport = z.infer<typeof payrollReportSchema>;

export const payrollQuerySchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
});
export type PayrollQuery = z.infer<typeof payrollQuerySchema>;

/**
 * 成本分析查询：与销售报表同日期口径，趋势固定按北京自然日。
 * 成本事实源在 API：食材成本来自库存 SALE/RETURN 流水，人员成本来自在职员工月薪。
 */
export const costReportQuerySchema = z
  .object({
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  })
  .refine((v) => !v.startDate || !v.endDate || v.startDate <= v.endDate, {
    message: "开始日期不能晚于结束日期",
    path: ["startDate"],
  })
  .refine((v) => withinMaxSpan(v.startDate, v.endDate), {
    message: `查询区间不能超过 ${MAX_REPORT_SPAN_DAYS} 天`,
    path: ["endDate"],
  });
export type CostReportQuery = z.infer<typeof costReportQuerySchema>;

/**
 * 成本核算指标（summary 与门店行共用同一组字段，单店与合并口径才能逐项对齐）。
 * - 食材成本拆两段：销售耗用（SALE − RETURN）+ 盘盈亏（COUNT_ADJUST，盘亏正 / 盘盈负）；
 *   两段相加 = 实际耗用，满足会计恒等式「期初库存 + 采购 − 期末库存 = 食材成本」。
 * - 三个率与净销售额同口径：食材率 = 食材 ÷ 净额，人工率 = 人员 ÷ 净额，FL = 两者之和 ÷ 净额；
 *   净额 ≤ 0 时记 0（前端显示「—」），不出现除零 / 负率。
 */
const costMetricsShape = {
  orderCount: z.number().int(),
  /** 收入侧：营业额 → 退款/退菜 → 折扣 → 净收入 */
  totalAmount: z.number(),
  refundAmount: z.number(),
  discountAmount: z.number(),
  netAmount: z.number(),
  /** 销售耗用（以销定耗）：SALE 扣减记正、RETURN 冲回记负 */
  salesCost: z.number(),
  /** 盘盈亏（损耗）：盘亏记正、盘盈冲减；来自盘点核对写入的 COUNT_ADJUST 流水 */
  wasteCost: z.number(),
  /** 食材成本 = 销售耗用 + 盘盈亏 = 实际耗用（等于「期初 + 采购 − 期末」） */
  goodsCost: z.number(),
  /** 损耗率（%）= 盘盈亏 ÷ 净销售额 */
  wasteRate: z.number(),
  /** 本期盘点差异流水条数：0 表示没核对过盘点单，损耗率应显示「未盘点」而不是 0% */
  countAdjustCount: z.number().int(),
  /** 采购入库金额：已审核采购单（approval 时间落在区间内）的总额 */
  purchaseAmount: z.number(),
  /** 期初库存账面金额（区间开始前，移动加权平均估值） */
  openingInventory: z.number(),
  /** 期末库存账面金额（区间结束时，移动加权平均估值） */
  closingInventory: z.number(),
  /** 库存周转天数 = 期末库存 ÷ 日均食材耗用（食材成本 ≤ 0 时记 0） */
  inventoryTurnoverDays: z.number(),
  /** 人员成本：在职月薪合计 ÷ 30 × 区间天数（见 COST_SCOPE_NOTE） */
  laborCost: z.number(),
  /** 在职人数（ACTIVE 且挂门店；总部职能岗不挂门店，不计入） */
  staffCount: z.number().int(),
  /** 贡献毛利 = 净销售额 − 食材成本 − 人员成本（= prime cost 之外的经营毛利，未扣期间费用） */
  grossProfit: z.number(),
  /** 期间费用（直接归属门店：房租/水电燃气/折旧/平台抽佣/营销推广/其他，按费用归属日落区间） */
  expenseAmount: z.number(),
  /** 门店净利润 = 贡献毛利 − 期间费用（不含所得税与折旧外摊销，口径固定为直接归属） */
  netProfit: z.number(),
  /** 净利率（%）= 净利润 ÷ 净销售额；净额 ≤ 0 记 0 */
  netProfitRate: z.number(),
  /** 食材成本率（%），餐饮口径的「原价率」 */
  foodCostRate: z.number(),
  /** 人工成本率（%），餐饮口径的「人件费率」 */
  laborRate: z.number(),
  /** 综合成本率（%）= 食材 + 人工，即餐饮的 FL / prime cost 比率 */
  costRate: z.number(),
};

export const costStoreSchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  ...costMetricsShape,
});
export type CostStore = z.infer<typeof costStoreSchema>;

/** 成本趋势点：人员成本按区间自然日平均分摊（月薪合计 ÷ 30），食材成本含盘盈亏。 */
export const costTrendPointSchema = z.object({
  label: z.string(),
  netAmount: z.number(),
  goodsCost: z.number(),
  laborCost: z.number(),
  grossProfit: z.number(),
});
export type CostTrendPoint = z.infer<typeof costTrendPointSchema>;

export const costReportSchema = z.object({
  range: z.object({ startDate: z.string(), endDate: z.string() }),
  summary: z.object(costMetricsShape),
  trend: z.array(costTrendPointSchema),
  byStore: z.array(costStoreSchema),
});
export type CostReport = z.infer<typeof costReportSchema>;

/** 经营总览查询：按自然月（YYYY-MM）看各店一表全貌 + 目标达成。 */
export const overviewQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "月份格式须为 YYYY-MM（如 2026-12）"),
});
export type OverviewQuery = z.infer<typeof overviewQuerySchema>;

export const OVERVIEW_ALERT_CODES = [
  "NO_TARGET",
  "REVENUE_BEHIND",
  "NET_PROFIT_BEHIND",
  "NET_LOSS",
  "FOOD_RATE_OVER",
  "LABOR_RATE_OVER",
  "NOT_COUNTED",
] as const;
export type OverviewAlertCode = (typeof OVERVIEW_ALERT_CODES)[number];

/** 门店异常/提示：总部经营总览的「待关注」清单（只提示，不改任何数字）。 */
export const overviewAlertSchema = z.object({
  code: z.enum(OVERVIEW_ALERT_CODES),
  severity: z.enum(["warn", "info"]),
  text: z.string(),
});
export type OverviewAlert = z.infer<typeof overviewAlertSchema>;

/** 单店总览行：成本分析一行的全部指标 + 本月目标与达成（未设目标时 target 为 null）。 */
export const overviewStoreSchema = costStoreSchema.extend({
  target: storeTargetSchema.nullable(),
  /** 净销售额达成率（%）= 净销售额 ÷ 营收目标；未设目标或有目标为 0 → null */
  revenueAchievementPct: z.number().nullable(),
  /** 净利达成率（%）= 净利润 ÷ 净利目标；目标为 0 或未设 → null（亏损目标负数也按实际 ÷ 目标算） */
  netProfitAchievementPct: z.number().nullable(),
  /** 食材率是否达标（实际 ≤ 目标）；未设目标 → null */
  foodCostRateOnTarget: z.boolean().nullable(),
  /** 人工率是否达标（实际 ≤ 目标）；未设目标 → null */
  laborRateOnTarget: z.boolean().nullable(),
  alerts: z.array(overviewAlertSchema),
});
export type OverviewStore = z.infer<typeof overviewStoreSchema>;

/** 全公司目标汇总：只统计「已设目标的门店」，未设目标的店不拉低达成率。 */
export const overviewTargetSummarySchema = z.object({
  configuredStores: z.number().int(),
  revenueTarget: z.number().nullable(),
  revenueAchievementPct: z.number().nullable(),
  netProfitTarget: z.number().nullable(),
  netProfitAchievementPct: z.number().nullable(),
  foodCostRateOverStores: z.number().int(),
  laborRateOverStores: z.number().int(),
});
export type OverviewTargetSummary = z.infer<typeof overviewTargetSummarySchema>;

/** 总部待办 · 近 N 日风控提醒（反结 / 退菜售后）：只提醒，不做审批或冻结。 */
export const HQ_RISK_DEFAULT_DAYS = 7;
export const hqRiskSummaryQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(30).default(HQ_RISK_DEFAULT_DAYS),
});
export type HqRiskSummaryQuery = z.infer<typeof hqRiskSummaryQuerySchema>;

export const hqRiskUnlockStoreSchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  count: z.number().int(),
});
export type HqRiskUnlockStore = z.infer<typeof hqRiskUnlockStoreSchema>;

export const hqRiskRefundStoreSchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  amount: z.number(),
  count: z.number().int(),
});
export type HqRiskRefundStore = z.infer<typeof hqRiskRefundStoreSchema>;

export const hqRiskSummarySchema = z.object({
  days: z.number().int(),
  startDate: z.string(),
  endDate: z.string(),
  /** 近 N 日反结次数（settlement_events.action = UNLOCK） */
  unlockCount: z.number().int(),
  unlockStores: z.array(hqRiskUnlockStoreSchema),
  /** 近 N 日退菜/售后金额：未收款单划菜 voided_amount + 售后调整单 amount */
  refundAmount: z.number(),
  refundCount: z.number().int(),
  refundStores: z.array(hqRiskRefundStoreSchema),
});
export type HqRiskSummary = z.infer<typeof hqRiskSummarySchema>;

export const overviewReportSchema = z.object({
  month: z.string(),
  range: z.object({ startDate: z.string(), endDate: z.string() }),
  /** 本月时间进度（%）：已过天数 ÷ 本月天数（北京自然日；未来月份 0，已结束 100） */
  monthProgressPct: z.number(),
  summary: z.object(costMetricsShape),
  targetSummary: overviewTargetSummarySchema,
  stores: z.array(overviewStoreSchema),
});
export type OverviewReport = z.infer<typeof overviewReportSchema>;

/** 门店日趋势可选天数档位（只给 7/14/30，避免任意大区间拖慢聚合）。 */
export const OVERVIEW_TREND_DAYS = [7, 14, 30] as const;
export type OverviewTrendDays = (typeof OVERVIEW_TREND_DAYS)[number];

/** 经营总览「门店 × 日趋势」查询：结束日缺省今天（北京自然日），days 缺省 7。 */
export const overviewDailyTrendQuerySchema = z.object({
  endDate: isoDateSchema.optional(),
  days: z
    .coerce.number()
    .int()
    .refine((v) => (OVERVIEW_TREND_DAYS as readonly number[]).includes(v), "days 仅支持 7/14/30")
    .default(7),
});
export type OverviewDailyTrendQuery = z.infer<typeof overviewDailyTrendQuerySchema>;

/** 门店某一天的营业额与订单数（已收款订单口径，按北京自然日）。 */
export const overviewDailyTrendCellSchema = z.object({
  date: z.string(),
  amount: z.number(),
  orderCount: z.number().int(),
});
export type OverviewDailyTrendCell = z.infer<typeof overviewDailyTrendCellSchema>;

export const overviewDailyTrendStoreSchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  totalAmount: z.number(),
  orderCount: z.number().int(),
  cells: z.array(overviewDailyTrendCellSchema),
});
export type OverviewDailyTrendStore = z.infer<typeof overviewDailyTrendStoreSchema>;

export const overviewDailyTrendSchema = z.object({
  days: z.number().int(),
  endDate: z.string(),
  dates: z.array(z.string()),
  stores: z.array(overviewDailyTrendStoreSchema),
  dailyTotals: z.array(overviewDailyTrendCellSchema),
});
export type OverviewDailyTrend = z.infer<typeof overviewDailyTrendSchema>;

