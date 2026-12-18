/** store 模块 Drizzle 表定义：组织树 / 门店 / 品牌菜品库 / 门店菜品。 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

/** 组织单元（邻接表：parent_id 指向父节点） */
export const orgUnits = pgTable(
  "org_units",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: varchar("code", { length: 32 }).notNull().unique(),
    name: varchar("name", { length: 64 }).notNull(),
    type: varchar("type", { length: 16 }).notNull(),
    parentId: uuid("parent_id"),
    status: varchar("status", { length: 16 }).notNull().default("ACTIVE"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_org_units_parent").on(t.parentId),
    index("idx_org_units_type").on(t.type),
  ],
);

/** 组织闭包表：配置时递归写，请求时按 ancestor 查全部后代，O(1) */
export const orgClosure = pgTable(
  "org_closure",
  {
    ancestorId: uuid("ancestor_id")
      .notNull()
      .references(() => orgUnits.id, { onDelete: "cascade" }),
    descendantId: uuid("descendant_id")
      .notNull()
      .references(() => orgUnits.id, { onDelete: "cascade" }),
    depth: integer("depth").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ancestorId, t.descendantId] })],
);

/** 门店经营实体（与 STORE 类型组织单元一一对应） */
export const stores = pgTable(
  "stores",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgUnitId: uuid("org_unit_id").notNull().unique().references(() => orgUnits.id),
    name: varchar("name", { length: 64 }).notNull(),
    address: varchar("address", { length: 200 }),
    phone: varchar("phone", { length: 20 }),
    businessHours: varchar("business_hours", { length: 100 }),
    status: varchar("status", { length: 16 }).notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

/** 品牌菜品库（总部维护：指导价 + 门店可改价范围） */
export const dishes = pgTable(
  "dishes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: varchar("code", { length: 32 }).notNull().unique(),
    name: varchar("name", { length: 64 }).notNull(),
    category: varchar("category", { length: 32 }),
    description: text("description"),
    imageUrl: varchar("image_url", { length: 300 }),
    guidePrice: numeric("guide_price", { precision: 10, scale: 2 }).notNull(),
    minPrice: numeric("min_price", { precision: 10, scale: 2 }).notNull(),
    maxPrice: numeric("max_price", { precision: 10, scale: 2 }).notNull(),
    status: varchar("status", { length: 16 }).notNull().default("ENABLED"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_dishes_status").on(t.status),
    index("idx_dishes_category").on(t.category),
    check("chk_dish_price_range", sql`${t.minPrice} <= ${t.guidePrice} and ${t.guidePrice} <= ${t.maxPrice}`),
  ],
);

/** 门店菜品（门店维度：售价 + 上下架） */
export const storeDishes = pgTable(
  "store_dishes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    dishId: uuid("dish_id")
      .notNull()
      .references(() => dishes.id, { onDelete: "cascade" }),
    price: numeric("price", { precision: 10, scale: 2 }).notNull(),
    status: varchar("status", { length: 16 }).notNull().default("ON_SALE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_store_dish").on(t.storeId, t.dishId),
    index("idx_store_dishes_store").on(t.storeId),
    index("idx_store_dishes_dish").on(t.dishId),
  ],
);

export type OrgUnitRow = typeof orgUnits.$inferSelect;
export type NewOrgUnitRow = typeof orgUnits.$inferInsert;
export type OrgClosureRow = typeof orgClosure.$inferSelect;
export type StoreRow = typeof stores.$inferSelect;
export type NewStoreRow = typeof stores.$inferInsert;
export type DishRow = typeof dishes.$inferSelect;
export type NewDishRow = typeof dishes.$inferInsert;
export type StoreDishRow = typeof storeDishes.$inferSelect;
export type NewStoreDishRow = typeof storeDishes.$inferInsert;
