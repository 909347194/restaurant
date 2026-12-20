/** schedule 模块 Drizzle 表定义：员工排班（按天，每人每天最多一条；全天上班 / 休上午 / 休下午 / 休一天）。 */
import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

export const employeeSchedules = pgTable(
  "employee_schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    /** 日历日 YYYY-MM-DD（无时区；pg date OID 1082 已按字符串返回） */
    workDate: date("work_date").notNull(),
    shiftCode: varchar("shift_code", { length: 16 }).notNull(),
    /** HH:mm；REST 为 null（与迁移 0035 的 time_pair 约束一致） */
    startTime: varchar("start_time", { length: 5 }),
    endTime: varchar("end_time", { length: 5 }),
    note: varchar("note", { length: 100 }),
    createdBy: uuid("created_by").references(() => employees.id),
    updatedBy: uuid("updated_by").references(() => employees.id),
    /** 最后修改人姓名快照（省一次联表；员工改名后历史排班仍显示当时姓名） */
    updatedByName: varchar("updated_by_name", { length: 32 }).notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_employee_schedules_emp_date").on(t.employeeId, t.workDate),
    index("idx_employee_schedules_store_date").on(t.storeId, t.workDate),
    check(
      "chk_employee_schedules_shift",
      sql`${t.shiftCode} in ('FULL','REST_AM','REST_PM','REST_FULL')`,
    ),
    check(
      "chk_employee_schedules_time_pair",
      sql`(${t.shiftCode} = 'REST_FULL' and ${t.startTime} is null and ${t.endTime} is null) or (${t.shiftCode} <> 'REST_FULL' and ${t.startTime} is not null and ${t.endTime} is not null)`,
    ),
  ],
);

export type EmployeeScheduleRow = typeof employeeSchedules.$inferSelect;
export type NewEmployeeScheduleRow = typeof employeeSchedules.$inferInsert;
