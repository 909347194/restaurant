import { z } from "zod";

/** 趋势粒度：日 / 月 / 年，对应前端折线图与日/月/年销售额诉求 */
export const SALES_GRANULARITIES = ["DAY", "MONTH", "YEAR"] as const;
export type SalesGranularity = (typeof SALES_GRANULARITIES)[number];

/** 销售报表查询：日期为 YYYY-MM-DD，缺省由后端默认近 30 天 */
export const salesReportQuerySchema = z
  .object({
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "开始日期格式须为 YYYY-MM-DD").optional(),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "结束日期格式须为 YYYY-MM-DD").optional(),
    storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
    granularity: z.enum(SALES_GRANULARITIES).optional(),
  })
  .refine((v) => !v.startDate || !v.endDate || v.startDate <= v.endDate, {
    message: "开始日期不能晚于结束日期",
    path: ["startDate"],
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

/** 资金日报查询：按北京自然日，缺省今天；不提供粒度，日报固定按日聚合。 */
export const fundsDailyQuerySchema = z
  .object({
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "开始日期格式须为 YYYY-MM-DD").optional(),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "结束日期格式须为 YYYY-MM-DD").optional(),
    storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  })
  .refine((v) => !v.startDate || !v.endDate || v.startDate <= v.endDate, {
    message: "开始日期不能晚于结束日期",
    path: ["startDate"],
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
