/**
 * announcement 模块 Drizzle 表定义：公告 + 目标门店 + 已读回执。
 * 范围模型（2026-12-21）：scopeType = ALL（全部门店）/ STORES（announcement_stores 里的门店集合）；
 * storeId 列为旧模型遗留（仅 STORES 且单店时冗余保存，兼容旧读取），新逻辑一律看 scopeType + announcementStores。
 */
import { sql } from "drizzle-orm";
import { check, index, pgTable, primaryKey, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

export const announcements = pgTable(
  "announcements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** 旧模型遗留（兼容读取）：仅 STORES 且恰好 1 家门店时为该门店 id，其余 NULL；新逻辑用 scopeType + announcementStores */
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "cascade" }),
    /** 范围类型：ALL = 全部门店；STORES = 指定门店（announcement_stores 关联行） */
    scopeType: varchar("scope_type", { length: 16 }).notNull().default("ALL"),
    title: varchar("title", { length: 60 }).notNull(),
    body: varchar("body", { length: 2000 }).notNull(),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    /** 撤回时间：非空即视为已撤回（立即从 App 消失） */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** 撤回人（留痕可追溯）；未撤回为 NULL */
    revokedBy: uuid("revoked_by").references(() => employees.id),
    revokedByName: varchar("revoked_by_name", { length: 32 }).notNull().default(""),
    createdBy: uuid("created_by").references(() => employees.id),
    /** 署名快照：发布人姓名 + 发布时身份（如「总部 · 超级管理员」「武汉光谷店 · 店长」） */
    createdByName: varchar("created_by_name", { length: 32 }).notNull().default(""),
    createdByTitle: varchar("created_by_title", { length: 64 }).notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_announcements_window").on(t.startAt, t.endAt),
    index("idx_announcements_store").on(t.storeId, t.createdAt),
    check("chk_announcements_scope_type", sql`${t.scopeType} in ('ALL', 'STORES')`),
    check("chk_announcements_window", sql`${t.endAt} > ${t.startAt}`),
    check("chk_announcements_title", sql`length(btrim(${t.title})) > 0`),
    check("chk_announcements_body", sql`length(btrim(${t.body})) > 0`),
  ],
);

/**
 * 公告目标门店（scopeType = STORES 时的门店集合 1..N）。
 * 单独建关联表而不是 uuid[]：门店外键有引用完整性、按门店查可见公告可走索引。
 */
export const announcementStores = pgTable(
  "announcement_stores",
  {
    announcementId: uuid("announcement_id")
      .notNull()
      .references(() => announcements.id, { onDelete: "cascade" }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.announcementId, t.storeId] }),
    index("idx_announcement_stores_store").on(t.storeId),
  ],
);

export type AnnouncementStoreRow = typeof announcementStores.$inferSelect;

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
