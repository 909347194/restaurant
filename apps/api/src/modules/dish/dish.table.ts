/**
 * 菜品档案表定义：品牌层事实（全网一份）与门店层经营信息（本店一份）。
 * 与《业务场景与领域设计》5.6 对齐：结构化事实可核验、可追溯；五组字段存 JSONB，
 * 审核状态与版本号用独立列，便于查询与状态机推进。
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { goods, stores } from "../store/store.table.js";

/** 品牌层档案：goodsId 唯一，一份菜品一份档案。 */
export const dishProfiles = pgTable(
  "dish_profiles",
  {
    goodsId: uuid("goods_id")
      .primaryKey()
      .references(() => goods.id, { onDelete: "cascade" }),
    /** JSONB 存 UpsertDishProfileInput（别名/标签/食材/过敏原/食安/来源/AI 草稿） */
    data: jsonb("data").notNull(),
    reviewStatus: varchar("review_status", { length: 16 }).notNull().default("DRAFT"),
    version: integer("version").notNull().default(1),
    maintainerId: uuid("maintainer_id"),
    reviewerId: uuid("reviewer_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_dish_profiles_review").on(t.reviewStatus),
    check("chk_dish_profiles_review", sql`${t.reviewStatus} in ('DRAFT','PENDING','PUBLISHED')`),
  ],
);

/** 门店层经营信息：storeId + goodsId 唯一，本店一份。 */
export const storeDishProfiles = pgTable(
  "store_dish_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    goodsId: uuid("goods_id")
      .notNull()
      .references(() => goods.id, { onDelete: "cascade" }),
    /** JSONB 存 UpsertStoreDishProfileInput（规格/份量/可售时段/套餐关系/做法差异） */
    data: jsonb("data").notNull(),
    version: integer("version").notNull().default(1),
    maintainerId: uuid("maintainer_id"),
    reviewerId: uuid("reviewer_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_store_dish_profiles").on(t.storeId, t.goodsId),
    index("idx_store_dish_profiles_store").on(t.storeId),
  ],
);

export type DishProfileRow = typeof dishProfiles.$inferSelect;
export type NewDishProfileRow = typeof dishProfiles.$inferInsert;
export type StoreDishProfileRow = typeof storeDishProfiles.$inferSelect;
export type NewStoreDishProfileRow = typeof storeDishProfiles.$inferInsert;
