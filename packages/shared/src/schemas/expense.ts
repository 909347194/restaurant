import { z } from "zod";
import { EXPENSE_CATEGORIES } from "../constants/finance.js";

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式须为 YYYY-MM-DD")
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, "日期不存在");

/** 金额：元，保留两位；上限 1 亿元防止误录把报表打爆。 */
const amountSchema = z
  .number()
  .finite("金额须为数字")
  .min(0, "金额不得为负")
  .max(100_000_000, "金额超出上限");

/** 新增期间费用：必须直接归属一家门店；归属日按北京自然日。 */
export const createExpenseSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  category: z.enum(EXPENSE_CATEGORIES, { message: "费用分类不合法" }),
  amount: amountSchema,
  incurredOn: isoDateSchema,
  note: z.string().trim().max(200, "备注最多 200 字").optional(),
});
export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;

/** 修改期间费用：门店与归属分类可改（改错店直接改正，不强制删除重建）。 */
export const updateExpenseSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  category: z.enum(EXPENSE_CATEGORIES, { message: "费用分类不合法" }).optional(),
  amount: amountSchema.optional(),
  incurredOn: isoDateSchema.optional(),
  note: z.string().trim().max(200, "备注最多 200 字").optional(),
});
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>;

/** 期间费用列表查询：按归属日区间（含两端），缺省近 30 天。 */
export const listExpensesQuerySchema = z
  .object({
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
    category: z.enum(EXPENSE_CATEGORIES).optional(),
  })
  .refine((v) => !v.startDate || !v.endDate || v.startDate <= v.endDate, {
    message: "开始日期不能晚于结束日期",
    path: ["startDate"],
  });
export type ListExpensesQuery = z.infer<typeof listExpensesQuerySchema>;

export const expenseSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  storeName: z.string(),
  category: z.enum(EXPENSE_CATEGORIES),
  amount: z.number(),
  incurredOn: z.string(),
  note: z.string(),
  createdByName: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Expense = z.infer<typeof expenseSchema>;

export const expenseCategoryTotalSchema = z.object({
  category: z.enum(EXPENSE_CATEGORIES),
  amount: z.number(),
});

/** 期间费用列表：明细 + 合计 + 按分类汇总（与成本报表同一期间费用口径）。 */
export const expenseListSchema = z.object({
  range: z.object({ startDate: z.string(), endDate: z.string() }),
  items: z.array(expenseSchema),
  total: z.number(),
  byCategory: z.array(expenseCategoryTotalSchema),
});
export type ExpenseList = z.infer<typeof expenseListSchema>;