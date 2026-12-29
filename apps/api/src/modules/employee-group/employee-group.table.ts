/** employee-group 模块 Drizzle 表定义：门店员工分组（排班页「快捷名单」）。 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

/** 分组主表：门店级，名称门店内唯一，sort_order 即界面展示顺序（整体保存时按提交顺序重排） */
export const employeeGroups = pgTable(
  "employee_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 20 }).notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    /** 最后整份保存的操作者（员工被硬删时置空，不牵连分组） */
    createdBy: uuid("created_by").references(() => employees.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_employee_groups_store_name").on(t.storeId, t.name),
    index("idx_employee_groups_store_sort").on(t.storeId, t.sortOrder),
    check("chk_employee_groups_name", sql`length(btrim(${t.name})) > 0`),
  ],
);

/** 分组成员：复合主键天然去重；员工硬删时级联清理，离职（status 变更）不删行、读取时过滤 */
export const employeeGroupMembers = pgTable(
  "employee_group_members",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => employeeGroups.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    /** 组内展示顺序（与排班页员工行顺序一致，便于对照） */
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.employeeId] }),
    index("idx_employee_group_members_employee").on(t.employeeId),
  ],
);

export type EmployeeGroupRow = typeof employeeGroups.$inferSelect;
export type EmployeeGroupMemberRow = typeof employeeGroupMembers.$inferSelect;
