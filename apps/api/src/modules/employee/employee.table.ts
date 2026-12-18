/** employee 模块 Drizzle 表定义：员工档案（含登录账户）。 */
import {
  boolean,
  char,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const employees = pgTable(
  "employees",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    employeeNo: char("employee_no", { length: 11 }).notNull().unique(),
    name: varchar("name", { length: 32 }).notNull(),
    phone: varchar("phone", { length: 20 }).notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    gender: varchar("gender", { length: 8 }).notNull().default("UNKNOWN"),
    roles: text("roles").array().notNull(),
    storeId: uuid("store_id"),
    hireDate: date("hire_date").notNull(),
    monthlySalary: numeric("monthly_salary", { precision: 10, scale: 2 }).notNull(),
    bankCardNo: varchar("bank_card_no", { length: 32 }),
    bankName: varchar("bank_name", { length: 64 }),
    remark: text("remark"),
    status: varchar("status", { length: 16 }).notNull().default("ACTIVE"),
    mustChangePassword: boolean("must_change_password").notNull().default(true),
    tokenVersion: integer("token_version").notNull().default(0),
    leftDate: date("left_date"),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_employees_status").on(t.status),
    index("idx_employees_store").on(t.storeId),
  ],
);

export type EmployeeRow = typeof employees.$inferSelect;
export type NewEmployeeRow = typeof employees.$inferInsert;
