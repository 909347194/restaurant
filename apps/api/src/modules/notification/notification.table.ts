/**
 * notification 模块 Drizzle 表定义：站内通知 + 设备推送令牌。
 * 与迁移 0053_notifications.sql 一一对应（列名 / 约束 / 索引同名）。
 */
import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    type: varchar("type", { length: 32 }).notNull(),
    title: varchar("title", { length: 80 }).notNull(),
    body: varchar("body", { length: 300 }).notNull().default(""),
    /** 深链参数（如 { route: "/schedule" }）；App 端按白名单路由处理 */
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_notifications_employee_created").on(t.employeeId, t.createdAt),
    check(
      "chk_notifications_type",
      sql`${t.type} in ('SCHEDULE_CHANGED', 'ATTENDANCE_PATCHED', 'ATTENDANCE_REVIEWED', 'ANNOUNCEMENT_PUBLISHED')`,
    ),
  ],
);

export const deviceTokens = pgTable(
  "device_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    /** ExpoPushToken（ExponentPushToken[...] / ExpoPushToken[...]）；全局唯一，换人登录时归属改到新员工 */
    token: text("token").notNull().unique(),
    platform: varchar("platform", { length: 16 }).notNull().default("unknown"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_device_tokens_employee").on(t.employeeId),
    check("chk_device_tokens_platform", sql`${t.platform} in ('ios', 'android', 'unknown')`),
  ],
);

export type NotificationRow = typeof notifications.$inferSelect;
export type NewNotificationRow = typeof notifications.$inferInsert;
export type DeviceTokenRow = typeof deviceTokens.$inferSelect;
