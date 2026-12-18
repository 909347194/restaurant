/** 商品二期表定义：规格 SKU + 选项组 Modifier。挂商品（品牌层），总部维护，门店只调基准价。 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  numeric,
  pgTable,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { goods } from "./store.table.js";

/** 商品规格：相对基准价的差价（可正可负），不是独立定价 */
export const goodsSkus = pgTable(
  "goods_skus",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    goodsId: uuid("goods_id")
      .notNull()
      .references(() => goods.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 32 }).notNull(),
    name: varchar("name", { length: 32 }).notNull(),
    priceAdjust: numeric("price_adjust", { precision: 10, scale: 2 }).notNull().default("0"),
    sortOrder: integer("sort_order").notNull().default(0),
    status: varchar("status", { length: 16 }).notNull().default("ENABLED"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_goods_skus_code").on(t.goodsId, t.code),
    index("idx_goods_skus_goods").on(t.goodsId),
    check("chk_goods_skus_status", sql`${t.status} in ('ENABLED','DISABLED')`),
  ],
);

/** 选项组：单选/多选、是否必选；加价但不生成 SKU */
export const optionGroups = pgTable(
  "option_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    goodsId: uuid("goods_id")
      .notNull()
      .references(() => goods.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 32 }).notNull(),
    selectMode: varchar("select_mode", { length: 16 }).notNull().default("SINGLE"),
    required: boolean("required").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    status: varchar("status", { length: 16 }).notNull().default("ENABLED"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_option_groups_name").on(t.goodsId, t.name),
    index("idx_option_groups_goods").on(t.goodsId),
    check("chk_option_groups_mode", sql`${t.selectMode} in ('SINGLE','MULTIPLE')`),
    check("chk_option_groups_status", sql`${t.status} in ('ENABLED','DISABLED')`),
  ],
);

/** 选项：可加价，下单写快照 */
export const options = pgTable(
  "options",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => optionGroups.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 32 }).notNull(),
    priceAdjust: numeric("price_adjust", { precision: 10, scale: 2 }).notNull().default("0"),
    sortOrder: integer("sort_order").notNull().default(0),
    status: varchar("status", { length: 16 }).notNull().default("ENABLED"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_options_name").on(t.groupId, t.name),
    index("idx_options_group").on(t.groupId),
    check("chk_options_status", sql`${t.status} in ('ENABLED','DISABLED')`),
  ],
);

export type GoodsSkuRow = typeof goodsSkus.$inferSelect;
export type NewGoodsSkuRow = typeof goodsSkus.$inferInsert;
export type OptionGroupRow = typeof optionGroups.$inferSelect;
export type NewOptionGroupRow = typeof optionGroups.$inferInsert;
export type OptionRow = typeof options.$inferSelect;
export type NewOptionRow = typeof options.$inferInsert;
