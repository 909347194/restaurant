/**
 * target 模块 Drizzle 表定义：门店月度目标（营收 / 食材率 / 人工率 / 净利）。
 * 粒度 = 门店 × 自然月（store_id, period_month 唯一）；未设目标的店没有行。
 */
import { sql } from "drizzle-orm";
import { check, index, numeric, pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

export const storeTargets = pgTable(
  "store_targets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    /** 目标月份 YYYY-MM（北京自然月） */
    periodMonth: varchar("period_month", { length: 7 }).notNull(),
    revenueTarget: numeric("revenue_target", { precision: 14, scale: 2 }).notNull(),
    /** 成本率目标为百分数（35.00 = 35%）；NULL = 本月不考核该项 */
    foodCostRateTarget: numeric("food_cost_rate_target", { precision: 6, scale: 2 }),
    laborRateTarget: numeric("labor_rate_target", { precision: 6, scale: 2 }),
    /** 净利目标允许为负（月度亏损预算） */
    netProfitTarget: numeric("net_profit_target", { precision: 14, scale: 2 }),
    updatedBy: uuid("updated_by").references(() => employees.id),
    updatedByName: varchar("updated_by_name", { length: 32 }).notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_store_targets_store_month").on(t.storeId, t.periodMonth),
    index("idx_store_targets_month").on(t.periodMonth),
    check("chk_store_targets_month", sql`${t.periodMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check("chk_store_targets_revenue", sql`${t.revenueTarget} >= 0`),
    check(
      "chk_store_targets_food_rate",
      sql`${t.foodCostRateTarget} is null or (${t.foodCostRateTarget} >= 0 and ${t.foodCostRateTarget} <= 100)`,
    ),
    check(
      "chk_store_targets_labor_rate",
      sql`${t.laborRateTarget} is null or (${t.laborRateTarget} >= 0 and ${t.laborRateTarget} <= 100)`,
    ),
  ],
);

export type StoreTargetRow = typeof storeTargets.$inferSelect;
export type NewStoreTargetRow = typeof storeTargets.$inferInsert;
