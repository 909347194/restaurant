/** announcement 模块 Drizzle 表定义：员工公告 + 已读回执。 */
import { sql } from "drizzle-orm";
import { check, index, pgTable, primaryKey, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

export const announcements = pgTable(
  "announcements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** NULL = 全部门店；有值只对该门店员工可见 */
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 60 }).notNull(),
    body: varchar("body", { length: 2000 }).notNull(),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    /** 撤回时间：非空即视为已撤回（立即从 App 消失） */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => employees.id),
    createdByName: varchar("created_by_name", { length: 32 }).notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_announcements_window").on(t.startAt, t.endAt),
    index("idx_announcements_store").on(t.storeId, t.createdAt),
    check("chk_announcements_window", sql`${t.endAt} > ${t.startAt}`),
    check("chk_announcements_title", sql`length(btrim(${t.title})) > 0`),
    check("chk_announcements_body", sql`length(btrim(${t.body})) > 0`),
  ],
);

export const announcementReads = pgTable(
  "announcement_reads",
  {
    announcementId: uuid("announcement_id")
      .notNull()
      .references(() => announcements.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.announcementId, t.employeeId] }),
    index("idx_announcement_reads_employee").on(t.employeeId, t.announcementId),
  ],
);

export type AnnouncementRow = typeof announcements.$inferSelect;
export type NewAnnouncementRow = typeof announcements.$inferInsert;
