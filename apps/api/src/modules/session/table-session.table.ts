/** session 模块 Drizzle 表定义：桌台会话（一桌一用餐一会话）。 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { diningTables, stores } from "../store/store.table.js";

export const tableSessions = pgTable(
  "table_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id),
    tableId: uuid("table_id")
      .notNull()
      .references(() => diningTables.id),
    status: varchar("status", { length: 16 }).notNull().default("OPEN"),
    partySize: integer("party_size").notNull(),
    /** 扫码开台可为空（顾客自助），POS 开台必为当前员工 */
    openedBy: uuid("opened_by").references(() => employees.id),
    openedByName: varchar("opened_by_name", { length: 32 }).notNull(),
    source: varchar("source", { length: 16 }).notNull().default("POS"),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    remark: varchar("remark", { length: 200 }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_table_sessions_store_status").on(t.storeId, t.status),
    index("idx_table_sessions_store_opened").on(t.storeId, t.openedAt),
    // 同桌同时只允许一个占用态会话（OPEN / SETTLED），与迁移 0020 一致
    uniqueIndex("uq_table_sessions_active_table")
      .on(t.tableId)
      .where(sql`status in ('OPEN','SETTLED')`),
    check("chk_table_sessions_status", sql`${t.status} in ('OPEN','SETTLED','CLOSED','ABANDONED')`),
    check("chk_table_sessions_party_size", sql`${t.partySize} between 1 and 99`),
    check("chk_table_sessions_source", sql`${t.source} in ('POS','QR')`),
  ],
);

export type TableSessionRow = typeof tableSessions.$inferSelect;
export type NewTableSessionRow = typeof tableSessions.$inferInsert;
