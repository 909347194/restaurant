/** 桌台档案表：店外管理端配置，店内收银台只读消费（迁移 0019）。 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { stores } from "./store.table.js";

export const diningTables = pgTable(
  "dining_tables",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 32 }).notNull(),
    zone: varchar("zone", { length: 32 }),
    capacity: integer("capacity").notNull(),
    status: varchar("status", { length: 16 }).notNull().default("ENABLED"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_dining_tables_name").on(t.storeId, t.name),
    index("idx_dining_tables_store").on(t.storeId, t.sortOrder),
    check("chk_dining_tables_capacity", sql`${t.capacity} > 0`),
    check("chk_dining_tables_status", sql`${t.status} in ('ENABLED','DISABLED')`),
  ],
);

export type DiningTableRow = typeof diningTables.$inferSelect;
export type NewDiningTableRow = typeof diningTables.$inferInsert;
