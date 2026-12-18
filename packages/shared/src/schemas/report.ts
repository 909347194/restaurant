import { z } from "zod";

/** 销售报表查询：日期为 YYYY-MM-DD，缺省由后端默认近 30 天 */
export const salesReportQuerySchema = z
  .object({
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "开始日期格式须为 YYYY-MM-DD").optional(),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "结束日期格式须为 YYYY-MM-DD").optional(),
    storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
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
  totalAmount: z.number(),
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

/** 销售报表输出：汇总 + 门店对比 + 商品排行（商品名取订单快照） */
export const salesReportSchema = z.object({
  range: z.object({ startDate: z.string(), endDate: z.string() }),
  summary: z.object({
    orderCount: z.number().int(),
    totalAmount: z.number(),
    averageOrderAmount: z.number(),
  }),
  byStore: z.array(storeSalesSchema),
  byGoods: z.array(goodsSalesSchema),
});
export type SalesReport = z.infer<typeof salesReportSchema>;
