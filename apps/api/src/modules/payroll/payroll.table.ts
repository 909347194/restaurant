/**
 * payroll 模块 Drizzle 表定义：员工工资条（一条 = 一名员工一个月）+ 明细项。
 * 金额 NUMERIC(12,2)：drizzle 以字符串返回，统一在 service 层转 number（避免浮点累加）。
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  numeric,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

export const payrollStatements = pgTable(
  "payroll_statements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    /** 归属月 YYYY-MM（东八区自然月） */
    periodMonth: varchar("period_month", { length: 7 }).notNull(),
    status: varchar("status", { length: 16 }).notNull().default("DRAFT"),
    /** NUMERIC 在 pg 驱动里是字符串，service 层 Number() 后再下发 */
    grossAmount: numeric("gross_amount", { precision: 12, scale: 2 }).notNull().default("0"),
    deductionAmount: numeric("deduction_amount", { precision: 12, scale: 2 })
      .notNull()
      .default("0"),
    netAmount: numeric("net_amount", { precision: 12, scale: 2 }).notNull().default("0"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    note: varchar("note", { length: 120 }),
    createdBy: uuid("created_by").references(() => employees.id),
    updatedBy: uuid("updated_by").references(() => employees.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_payroll_statements_emp_month").on(t.employeeId, t.periodMonth),
    index("idx_payroll_statements_emp_month").on(t.employeeId, t.periodMonth),
    index("idx_payroll_statements_store_month").on(t.storeId, t.periodMonth),
    check("chk_payroll_statements_month", sql`${t.periodMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check("chk_payroll_statements_status", sql`${t.status} in ('DRAFT','CONFIRMED','PAID')`),
    check(
      "chk_payroll_statements_paid_at",
      sql`(${t.status} = 'PAID' and ${t.paidAt} is not null) or (${t.status} <> 'PAID' and ${t.paidAt} is null)`,
    ),
  ],
);

export const payrollStatementItems = pgTable(
  "payroll_statement_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    statementId: uuid("statement_id")
      .notNull()
      .references(() => payrollStatements.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 16 }).notNull(),
    category: varchar("category", { length: 32 }).notNull(),
    /** 科目中文名快照 */
    label: varchar("label", { length: 40 }).notNull(),
    /** 始终非负，方向由 kind 决定 */
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_payroll_items_statement").on(t.statementId, t.sortOrder),
    check("chk_payroll_items_kind", sql`${t.kind} in ('EARNING','DEDUCTION')`),
    check("chk_payroll_items_amount", sql`${t.amount} >= 0`),
  ],
);

export type PayrollStatementRow = typeof payrollStatements.$inferSelect;
export type NewPayrollStatementRow = typeof payrollStatements.$inferInsert;
export type PayrollStatementItemRow = typeof payrollStatementItems.$inferSelect;
export type NewPayrollStatementItemRow = typeof payrollStatementItems.$inferInsert;
