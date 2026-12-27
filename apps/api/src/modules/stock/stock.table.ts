/** stock 模块 Drizzle 表定义：采购单 / 采购明细 / 库存账面 / 库存流水。 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  numeric,
  pgTable,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { goods, stores } from "../store/store.table.js";

/** 采购单：DRAFT 草稿不影响库存；APPROVED 审核入库后写库存流水。 */
export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderNo: varchar("order_no", { length: 32 }).notNull().unique(),
    storeId: uuid("store_id").notNull().references(() => stores.id),
    supplierName: varchar("supplier_name", { length: 64 }),
    /** 供应商主数据 ID（可空：允许只填名称的临时供应商；FK 由迁移 0067 建） */
    supplierId: uuid("supplier_id"),
    status: varchar("status", { length: 16 }).notNull().default("DRAFT"),
    totalAmount: numeric("total_amount", { precision: 10, scale: 2 }).notNull().default("0"),
    note: varchar("note", { length: 200 }),
    operatorId: uuid("operator_id").notNull().references(() => employees.id),
    operatorName: varchar("operator_name", { length: 32 }).notNull(),
    approvedBy: uuid("approved_by").references(() => employees.id),
    approvedByName: varchar("approved_by_name", { length: 32 }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    /** 建单来源端（迁移 0044） */
    source: varchar("source", { length: 24 }).notNull().default("unknown"),
    /** 审核入库来源端：谁在哪个端把货入的账（未审核为空） */
    approvedSource: varchar("approved_source", { length: 24 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_purchase_orders_store").on(t.storeId),
    index("idx_purchase_orders_status").on(t.status),
    index("idx_purchase_orders_created_at").on(t.createdAt),
    check("chk_purchase_order_status", sql`${t.status} in ('DRAFT','APPROVED')`),
  ],
);

/** 采购明细：goodsName/unit 为下单时快照，品牌层改名不影响历史单据。 */
export const purchaseOrderItems = pgTable(
  "purchase_order_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    purchaseOrderId: uuid("purchase_order_id")
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: "cascade" }),
    goodsId: uuid("goods_id").notNull().references(() => goods.id),
    goodsName: varchar("goods_name", { length: 64 }).notNull(),
    unit: varchar("unit", { length: 16 }).notNull(),
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull(),
    unitCost: numeric("unit_cost", { precision: 10, scale: 2 }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_purchase_items_order").on(t.purchaseOrderId)],
);

/** 库存账面：门店 × 商品唯一一行。 */
export const inventories = pgTable(
  "inventories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id").notNull().references(() => stores.id),
    goodsId: uuid("goods_id").notNull().references(() => goods.id),
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull().default("0"),
    avgCost: numeric("avg_cost", { precision: 10, scale: 4 }).notNull().default("0"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_inventories_store_goods").on(t.storeId, t.goodsId),
    index("idx_inventories_store").on(t.storeId),
    index("idx_inventories_goods").on(t.goodsId),
    // 与 0015_inventory.sql 保持一致：ORM 定义不能比迁移少约束
    check("chk_inventories_quantity_nonneg", sql`${t.quantity} >= 0`),
    check("chk_inventories_avg_cost_nonneg", sql`${t.avgCost} >= 0`),
  ],
);

/** 库存流水：所有增减留痕。 */
export const inventoryMovements = pgTable(
  "inventory_movements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id").notNull().references(() => stores.id),
    goodsId: uuid("goods_id").notNull().references(() => goods.id),
    type: varchar("type", { length: 16 }).notNull(),
    qtyDelta: numeric("qty_delta", { precision: 12, scale: 3 }).notNull(),
    avgCostAfter: numeric("avg_cost_after", { precision: 10, scale: 4 }).notNull().default("0"),
    refType: varchar("ref_type", { length: 32 }),
    refId: uuid("ref_id"),
    /** 盘点调整/冲销原因（必填场景由 service 校验）；采购入库为 NULL */
    reason: varchar("reason", { length: 200 }),
    operatorId: uuid("operator_id").notNull().references(() => employees.id),
    operatorName: varchar("operator_name", { length: 32 }).notNull(),
    /** 写操作来源端（迁移 0044）：desktop-workbench / web / system 自动扣减冲回 */
    source: varchar("source", { length: 24 }).notNull().default("unknown"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_inventory_movements_store_goods").on(t.storeId, t.goodsId),
    index("idx_inventory_movements_type").on(t.type),
    index("idx_inventory_movements_created_at").on(t.createdAt),
    // 与 0015_inventory.sql 的 DO 块约束同名同口径
    check(
      "chk_inventory_movement_type",
      sql`${t.type} in ('PURCHASE','SALE','RETURN','COUNT_ADJUST')`,
    ),
  ],
);

export type PurchaseOrderRow = typeof purchaseOrders.$inferSelect;
export type NewPurchaseOrderRow = typeof purchaseOrders.$inferInsert;
export type PurchaseOrderItemRow = typeof purchaseOrderItems.$inferSelect;
export type NewPurchaseOrderItemRow = typeof purchaseOrderItems.$inferInsert;
export type InventoryRow = typeof inventories.$inferSelect;
export type NewInventoryRow = typeof inventories.$inferInsert;
export type InventoryMovementRow = typeof inventoryMovements.$inferSelect;
export type NewInventoryMovementRow = typeof inventoryMovements.$inferInsert;

/**
 * 库存盘点单（迁移 0047）：门店在桌面工作台录入（PENDING，不改库存）→ 管理端核对
 * （CONFIRMED 按差额调账写流水 / REJECTED 仅记原因）。录入与核对分离，各自留来源端。
 */
export const inventoryCounts = pgTable(
  "inventory_counts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countNo: varchar("count_no", { length: 32 }).notNull().unique(),
    storeId: uuid("store_id").notNull().references(() => stores.id),
    status: varchar("status", { length: 16 }).notNull().default("PENDING"),
    note: varchar("note", { length: 200 }),
    createdBy: uuid("created_by").notNull().references(() => employees.id),
    createdByName: varchar("created_by_name", { length: 32 }).notNull(),
    reviewedBy: uuid("reviewed_by").references(() => employees.id),
    reviewedByName: varchar("reviewed_by_name", { length: 32 }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewNote: varchar("review_note", { length: 200 }),
    /** 录入来源端（desktop-workbench） */
    source: varchar("source", { length: 24 }).notNull().default("unknown"),
    /** 核对来源端（web） */
    reviewedSource: varchar("reviewed_source", { length: 24 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_inventory_counts_store").on(t.storeId),
    index("idx_inventory_counts_status").on(t.status),
    index("idx_inventory_counts_created_at").on(t.createdAt),
    check("inventory_counts_status_check", sql`${t.status} in ('PENDING','CONFIRMED','REJECTED')`),
  ],
);

/** 盘点单明细：goodsName/unit/bookQuantity 为录入时快照，diff = 实盘 − 账面。 */
export const inventoryCountItems = pgTable(
  "inventory_count_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countId: uuid("count_id")
      .notNull()
      .references(() => inventoryCounts.id, { onDelete: "cascade" }),
    goodsId: uuid("goods_id").notNull().references(() => goods.id),
    goodsName: varchar("goods_name", { length: 64 }).notNull(),
    unit: varchar("unit", { length: 16 }).notNull(),
    bookQuantity: numeric("book_quantity", { precision: 12, scale: 3 }).notNull(),
    countedQuantity: numeric("counted_quantity", { precision: 12, scale: 3 }).notNull(),
    diff: numeric("diff", { precision: 12, scale: 3 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_inventory_count_items_count_goods").on(t.countId, t.goodsId),
    index("idx_inventory_count_items_count").on(t.countId),
    check("chk_inventory_count_items_counted_nonneg", sql`${t.countedQuantity} >= 0`),
    check("chk_inventory_count_items_book_nonneg", sql`${t.bookQuantity} >= 0`),
  ],
);

export type InventoryCountRow = typeof inventoryCounts.$inferSelect;
export type NewInventoryCountRow = typeof inventoryCounts.$inferInsert;
export type InventoryCountItemRow = typeof inventoryCountItems.$inferSelect;
export type NewInventoryCountItemRow = typeof inventoryCountItems.$inferInsert;
