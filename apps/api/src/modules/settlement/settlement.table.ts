/** settlement 模块 Drizzle 表定义：日结单 + 锁定/反结审计。 */
import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  pgTable,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

/** 日结单：门店 × 北京自然日唯一一行；金额不落快照，汇总实时复用资金日报口径。 */
export const dailySettlements = pgTable(
  "daily_settlements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id").notNull().references(() => stores.id),
    bizDate: date("biz_date").notNull(),
    status: varchar("status", { length: 16 }).notNull().default("OPEN"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: uuid("locked_by").references(() => employees.id),
    lockedByName: varchar("locked_by_name", { length: 32 }),
    unlockedAt: timestamp("unlocked_at", { withTimezone: true }),
    unlockedBy: uuid("unlocked_by").references(() => employees.id),
    unlockedByName: varchar("unlocked_by_name", { length: 32 }),
    unlockReason: varchar("unlock_reason", { length: 300 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_daily_settlement_store_date").on(t.storeId, t.bizDate),
    index("idx_daily_settlements_store").on(t.storeId),
    index("idx_daily_settlements_biz_date").on(t.bizDate),
    index("idx_daily_settlements_status").on(t.status),
    check("chk_daily_settlement_status", sql`${t.status} in ('OPEN','LOCKED')`),
  ],
);

/** 审计：每次锁定/反结留痕，链出操作人与原因。 */
export const settlementEvents = pgTable(
  "settlement_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    settlementId: uuid("settlement_id")
      .notNull()
      .references(() => dailySettlements.id, { onDelete: "cascade" }),
    action: varchar("action", { length: 16 }).notNull(),
    reason: varchar("reason", { length: 300 }),
    actorId: uuid("actor_id").references(() => employees.id),
    actorName: varchar("actor_name", { length: 32 }),
    /** 写操作来源端（迁移 0044）：web 店外兜底 / desktop-workbench 店内主写 / system */
    source: varchar("source", { length: 24 }).notNull().default("unknown"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_settlement_events_settlement").on(t.settlementId, t.createdAt),
    check("chk_settlement_event_action", sql`${t.action} in ('LOCK','UNLOCK')`),
  ],
);

export type DailySettlementRow = typeof dailySettlements.$inferSelect;
export type NewDailySettlementRow = typeof dailySettlements.$inferInsert;
export type SettlementEventRow = typeof settlementEvents.$inferSelect;
export type NewSettlementEventRow = typeof settlementEvents.$inferInsert;
