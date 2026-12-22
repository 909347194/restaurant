import { z } from "zod";
import {
  PAYROLL_ITEM_CATEGORY_CODES,
  PAYROLL_MONTH_RE,
  PAYROLL_NOTE_MAX,
  PAYROLL_STATEMENT_STATUSES,
} from "../constants/payroll.js";

/**
 * 工资条契约（员工端只读本人）。
 *
 * `GET /api/v1/payroll/me?month=2026-12`
 * - 不带 month：返回最近一个有工资单的月份（没有则 statement=null）；
 * - 返回 months：本人近 12 个有工资单的月份（倒序），供 App 翻月份；
 * - employeeId 一律取当前登录者，接口不接受客户端传员工。
 */
export const payrollMonthSchema = z.string().regex(PAYROLL_MONTH_RE, "月份格式须为 YYYY-MM");

export const payrollItemSchema = z.object({
  id: z.string(),
  category: z.enum(PAYROLL_ITEM_CATEGORY_CODES as [string, ...string[]]),
  /** 科目中文名快照（历史工资单不随字典改名而变） */
  label: z.string(),
  kind: z.enum(["EARNING", "DEDUCTION"]),
  /** 始终为非负数；扣款项在 UI 上显示为 −amount */
  amount: z.number(),
});
export type PayrollItem = z.infer<typeof payrollItemSchema>;

export const payrollStatementSchema = z.object({
  id: z.string(),
  month: payrollMonthSchema,
  status: z.enum(PAYROLL_STATEMENT_STATUSES),
  /** 应发合计 */
  grossAmount: z.number(),
  /** 扣款合计（正数） */
  deductionAmount: z.number(),
  /** 实发 = 应发 − 扣款（服务端算，客户端只展示） */
  netAmount: z.number(),
  /** 发放时间（ISO；仅 PAID 有值） */
  paidAt: z.string().nullable(),
  note: z.string().nullable(),
  items: z.array(payrollItemSchema),
});
export type PayrollStatement = z.infer<typeof payrollStatementSchema>;

export const myPayrollQuerySchema = z.object({
  month: payrollMonthSchema.optional(),
});
export type MyPayrollQuery = z.infer<typeof myPayrollQuerySchema>;

export const myPayrollResponseSchema = z.object({
  /** 本次返回的月份；无任何工资单时为请求月份或当前月 */
  month: payrollMonthSchema,
  statement: payrollStatementSchema.nullable(),
  /** 本人有工资单的月份，倒序（最多 12 个） */
  months: z.array(payrollMonthSchema),
});
export type MyPayrollResponse = z.infer<typeof myPayrollResponseSchema>;

/** 管理端（财务）写入用：M5 只做本人只读，字典先固化下来避免后续改名 */
export const payrollItemInputSchema = z.object({
  category: z.enum(PAYROLL_ITEM_CATEGORY_CODES as [string, ...string[]]),
  label: z.string().max(40).optional(),
  amount: z.number().min(0).max(10_000_000),
});

export const payrollStatementUpsertSchema = z.object({
  storeId: z.string().uuid(),
  employeeId: z.string().uuid(),
  month: payrollMonthSchema,
  note: z.string().max(PAYROLL_NOTE_MAX).optional(),
  items: z.array(payrollItemInputSchema).max(40),
});
export type PayrollStatementUpsertInput = z.infer<typeof payrollStatementUpsertSchema>;
