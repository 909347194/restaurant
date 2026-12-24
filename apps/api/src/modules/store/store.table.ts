/** store 模块 Drizzle 表定义：组织树 / 门店 / 品牌商品库 / 门店商品 / 分类 / 分发。 */
import { sql } from "drizzle-orm";
import { geometryPoint } from "../../infra/db/columns.js";
import {
  boolean,
  check,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  smallint,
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
    /** 门店坐标（迁移 0037）：考勤打卡围栏用；未配置为 NULL（不谎称校验通过） */
    latitude: numeric("latitude", { precision: 9, scale: 6 }),
    longitude: numeric("longitude", { precision: 9, scale: 6 }),
    /**
     * PostGIS 点（WGS84 / SRID 4326），由经纬度即时生成：只读，不参与写入。
     * 空间查询（ST_DWithin / ST_Distance，geography 口径 = 米）走它 + GIST 索引。
     */
    location: geometryPoint("location").generatedAlwaysAs(
      sql`case when latitude is null or longitude is null then null
          else ST_SetSRID(ST_MakePoint(longitude::double precision, latitude::double precision), 4326)
      end`,
    ),
    /** 门店级出单时机（迁移 0024）：ON_ORDER=落单即出后厨单；ON_PAY=收款后出后厨单 */
    kitchenPrintTiming: varchar("kitchen_print_timing", { length: 16 }).notNull().default("ON_ORDER"),
    /** 后厨大屏展示配置（迁移 0062）：自动轮换 / 每桌秒数 / 轮换顺序 / 是否显示等待时长 */
    kdsAutoRotate: boolean("kds_auto_rotate").notNull().default(true),
    kdsRotateSeconds: smallint("kds_rotate_seconds").notNull().default(5),
    kdsRotateOrder: varchar("kds_rotate_order", { length: 8 }).notNull().default("FIFO"),
    kdsShowWaitTime: boolean("kds_show_wait_time").notNull().default(true),
    status: varchar("status", { length: 16 }).notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("chk_stores_kitchen_print_timing", sql`${t.kitchenPrintTiming} in ('ON_ORDER','ON_PAY')`),
    check("chk_stores_kds_rotate_seconds", sql`${t.kdsRotateSeconds} between 2 and 30`),
    check("chk_stores_kds_rotate_order", sql`${t.kdsRotateOrder} in ('FIFO','TABLE')`),
  ],
);

/** 商品分类树（邻接表；层级浅，递归 CTE 即可，不必闭包） */
export const categories = pgTable(
  "categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: varchar("code", { length: 32 }).notNull().unique(),
    name: varchar("name", { length: 64 }).notNull(),
    parentId: uuid("parent_id"),
    sortOrder: integer("sort_order").notNull().default(0),
    status: varchar("status", { length: 16 }).notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_categories_parent").on(t.parentId)],
);

/** 品牌商品库（总部维护：菜 / 酒水 / 包装零售；指导价 + 门店可改价范围） */
export const goods = pgTable(
  "goods",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: varchar("code", { length: 32 }).notNull().unique(),
    name: varchar("name", { length: 64 }).notNull(),
    /** 所属分类（categories 树节点）；分类唯一真相，旧 category 文本列已移除 */
    categoryId: uuid("category_id").references(() => categories.id),
    description: text("description"),
    imageUrl: varchar("image_url", { length: 300 }),
    /** 计价类型：FIXED=固定价；WEIGHTED=单价×重量（一期手工输入重量） */
    pricingType: varchar("pricing_type", { length: 16 }).notNull().default("FIXED"),
    /** 计量单位：份/个/斤/kg */
    unit: varchar("unit", { length: 16 }).notNull().default("份"),
    guidePrice: numeric("guide_price", { precision: 10, scale: 2 }).notNull(),
    minPrice: numeric("min_price", { precision: 10, scale: 2 }).notNull(),
    maxPrice: numeric("max_price", { precision: 10, scale: 2 }).notNull(),
    /** 分发策略：ALL=全网可见（默认），PARTIAL=仅按 goods_scope 授权可见 */
    distributionScope: varchar("distribution_scope", { length: 16 }).notNull().default("ALL"),
    status: varchar("status", { length: 16 }).notNull().default("ENABLED"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_goods_status").on(t.status),
    index("idx_goods_category").on(t.categoryId),
    check("chk_goods_price_range", sql`${t.minPrice} <= ${t.guidePrice} and ${t.guidePrice} <= ${t.maxPrice}`),
    check("chk_goods_distribution_scope", sql`${t.distributionScope} in ('ALL','PARTIAL')`),
    check("chk_goods_pricing_type", sql`${t.pricingType} in ('FIXED','WEIGHTED')`),
  ],
);

/** 门店商品（门店维度：售价 + 上下架）。称重商品的 price 是单位单价。 */
export const storeGoods = pgTable(
  "store_goods",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    goodsId: uuid("goods_id")
      .notNull()
      .references(() => goods.id, { onDelete: "cascade" }),
    price: numeric("price", { precision: 10, scale: 2 }).notNull(),
    status: varchar("status", { length: 16 }).notNull().default("ON_SALE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_store_goods").on(t.storeId, t.goodsId),
    index("idx_store_goods_store").on(t.storeId),
    index("idx_store_goods_goods").on(t.goodsId),
  ],
);

/**
 * 商品分发白名单：仅当所属商品 distribution_scope=PARTIAL 时有数据。
 * org_unit_id 挂组织节点而非门店，门店经闭包继承祖先授权。
 * 一期只做「允许」白名单，不做排除模式（业务上无「全网可卖、排除个别店」场景）。
 */
export const goodsScopes = pgTable(
  "goods_scope",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    goodsId: uuid("goods_id")
      .notNull()
      .references(() => goods.id, { onDelete: "cascade" }),
    orgUnitId: uuid("org_unit_id")
      .notNull()
      .references(() => orgUnits.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_goods_scope").on(t.goodsId, t.orgUnitId),
    index("idx_goods_scope_goods").on(t.goodsId),
    index("idx_goods_scope_org").on(t.orgUnitId),
  ],
);

/** 桌台档案（门店前厅配置；占用态是派生态不落库） */
export const diningTables = pgTable(
  "dining_tables",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id),
    name: varchar("name", { length: 32 }).notNull(),
    zone: varchar("zone", { length: 32 }),
    capacity: integer("capacity").notNull().default(4),
    status: varchar("status", { length: 16 }).notNull().default("ENABLED"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_dining_table_store_name").on(t.storeId, t.name),
    index("idx_dining_tables_store").on(t.storeId, t.sortOrder),
    check("chk_dining_table_status", sql`${t.status} in ('ENABLED','DISABLED')`),
    check("chk_dining_table_capacity", sql`${t.capacity} between 1 and 99`),
  ],
);

export type OrgUnitRow = typeof orgUnits.$inferSelect;
export type NewOrgUnitRow = typeof orgUnits.$inferInsert;
export type OrgClosureRow = typeof orgClosure.$inferSelect;
export type StoreRow = typeof stores.$inferSelect;
export type NewStoreRow = typeof stores.$inferInsert;
export type CategoryRow = typeof categories.$inferSelect;
export type NewCategoryRow = typeof categories.$inferInsert;
export type GoodsRow = typeof goods.$inferSelect;
export type NewGoodsRow = typeof goods.$inferInsert;
export type GoodsScopeRow = typeof goodsScopes.$inferSelect;
export type NewGoodsScopeRow = typeof goodsScopes.$inferInsert;
export type StoreGoodsRow = typeof storeGoods.$inferSelect;
export type NewStoreGoodsRow = typeof storeGoods.$inferInsert;
export type DiningTableRow = typeof diningTables.$inferSelect;
export type NewDiningTableRow = typeof diningTables.$inferInsert;
