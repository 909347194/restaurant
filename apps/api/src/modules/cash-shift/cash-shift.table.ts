/** cash-shift 模块 Drizzle 表定义：交班记录（渠道汇总快照 + 长短款）。 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  numeric,
  pgTable,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type { CashShiftChannelSummary } from "@restaurant/shared";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

export const cashShiftReports = pgTable(
  "cash_shift_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id),
    cashierId: uuid("cashier_id")
      .notNull()
      .references(() => employees.id),
    /** 姓名快照：员工改名后历史交班单不变 */
    cashierName: varchar("cashier_name", { length: 32 }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
    cashExpected: numeric("cash_expected", { precision: 12, scale: 2 }).notNull(),
    cashFloat: numeric("cash_float", { precision: 12, scale: 2 }).notNull(),
    cashCounted: numeric("cash_counted", { precision: 12, scale: 2 }).notNull(),
    cashDiff: numeric("cash_diff", { precision: 12, scale: 2 }).notNull(),
    channelSummary: jsonb("channel_summary").$type<CashShiftChannelSummary[]>().notNull().default([]),
    remark: varchar("remark", { length: 200 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_cash_shift_reports_store").on(t.storeId, t.createdAt),
    index("idx_cash_shift_reports_window").on(t.storeId, t.startedAt, t.endedAt),
    check("chk_cash_shift_window", sql`${t.endedAt} >= ${t.startedAt}`),
    check("chk_cash_shift_float", sql`${t.cashFloat} >= 0`),
    check("chk_cash_shift_counted", sql`${t.cashCounted} >= 0`),
  ],
);

export type CashShiftReportRow = typeof cashShiftReports.$inferSelect;
export type NewCashShiftReportRow = typeof cashShiftReports.$inferInsert;
