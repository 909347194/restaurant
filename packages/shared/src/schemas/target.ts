import { z } from "zod";
import { TARGET_MONTH_REGEX } from "../constants/finance.js";

const monthSchema = z
  .string()
  .regex(TARGET_MONTH_REGEX, "月份格式须为 YYYY-MM（如 2026-12）");

const rateSchema = z
  .number()
  .finite("比率须为数字")
  .min(0, "比率不得为负")
  .max(100, "比率不得超过 100%");

/** 设置门店月度目标（按 storeId + month upsert）：营收目标必填，成本率/净利目标可空（不考核）。 */
export const upsertTargetSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  month: monthSchema,
  revenueTarget: z
    .number()
    .finite("营收目标须为数字")
    .min(0, "营收目标不得为负")
    .max(1_000_000_000, "营收目标超出上限"),
  foodCostRateTarget: rateSchema.nullable().optional(),
  laborRateTarget: rateSchema.nullable().optional(),
  netProfitTarget: z
    .number()
    .finite("净利目标须为数字")
    .min(-1_000_000_000, "净利目标超出下限")
    .max(1_000_000_000, "净利目标超出上限")
    .nullable()
    .optional(),
});
export type UpsertTargetInput = z.infer<typeof upsertTargetSchema>;

export const listTargetsQuerySchema = z.object({
  month: monthSchema,
});
export type ListTargetsQuery = z.infer<typeof listTargetsQuerySchema>;

export const storeTargetSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  storeName: z.string(),
  month: z.string(),
  revenueTarget: z.number(),
  foodCostRateTarget: z.number().nullable(),
  laborRateTarget: z.number().nullable(),
  netProfitTarget: z.number().nullable(),
  updatedByName: z.string(),
  updatedAt: z.string(),
});
export type StoreTarget = z.infer<typeof storeTargetSchema>;

/** 某月目标列表：只返回已设目标的门店行（未设 → 无行，前端显示「未设目标」）。 */
export const targetListSchema = z.object({
  month: z.string(),
  items: z.array(storeTargetSchema),
});
export type TargetList = z.infer<typeof targetListSchema>;