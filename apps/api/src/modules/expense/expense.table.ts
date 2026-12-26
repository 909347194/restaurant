/**
 * expense 模块 Drizzle 表定义：期间费用（直接归属门店，不做跨店分摊）。
 * 期间费用是期间成本：不进食材成本、不进库存，只用于把贡献毛利算到门店净利润。
 */
import { sql } from "drizzle-orm";
import { check, date, index, numeric, pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    /** 分类：RENT / UTILITIES / DEPRECIATION / PLATFORM_COMMISSION / MARKETING / OTHER */
    category: varchar("category", { length: 24 }).notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    /** 费用归属日（北京自然日，date 存 YYYY-MM-DD）：按归属日落区间，不按录入时间 */
    incurredOn: date("incurred_on", { mode: "string" }).notNull(),
    note: varchar("note", { length: 200 }).notNull().default(""),
    createdBy: uuid("created_by").references(() => employees.id),
    createdByName: varchar("created_by_name", { length: 32 }).notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_expenses_store_date").on(t.storeId, t.incurredOn),
    check(
      "chk_expenses_category",
      sql`${t.category} in ('RENT','UTILITIES','DEPRECIATION','PLATFORM_COMMISSION','MARKETING','OTHER')`,
    ),
    check("chk_expenses_amount", sql`${t.amount} >= 0`),
  ],
);

export type ExpenseRow = typeof expenses.$inferSelect;
export type NewExpenseRow = typeof expenses.$inferInsert;