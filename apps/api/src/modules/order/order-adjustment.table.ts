/** 订单售后调整表：退款 / 退菜 / 折扣；不改订单主状态机。 */
import { check, index, integer, numeric, pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";
import { orderItems, orders } from "./order.table.js";

/** 调整单头：金额正数存储，语义由 type 决定；报表按扣减项解释。 */
export const orderAdjustments = pgTable(
  "order_adjustments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").notNull().references(() => stores.id),
    type: varchar("type", { length: 16 }).notNull(),
    amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
    reason: varchar("reason", { length: 200 }).notNull(),
    operatorId: uuid("operator_id").notNull().references(() => employees.id),
    /** 操作人姓名快照：后续员工改名不影响历史审计记录 */
    operatorName: varchar("operator_name", { length: 32 }).notNull(),
    /** 资金复核人：退款/免单必填（与操作人不同的经理/超管；财务已收口只读） */
    approverId: uuid("approver_id").references(() => employees.id),
    approverName: varchar("approver_name", { length: 32 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_order_adjustments_order").on(t.orderId),
    index("idx_order_adjustments_store").on(t.storeId),
    index("idx_order_adjustments_created_at").on(t.createdAt),
    index("idx_order_adjustments_approver").on(t.approverId),
    check("chk_order_adjustment_type", sql`${t.type} in ('REFUND','RETURN_ITEM','DISCOUNT')`),
  ],
);

/** 退菜明细：金额来自订单行快照，不随商品主数据变化。 */
export const orderAdjustmentItems = pgTable(
  "order_adjustment_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adjustmentId: uuid("adjustment_id")
      .notNull()
      .references(() => orderAdjustments.id, { onDelete: "cascade" }),
    orderItemId: uuid("order_item_id").notNull().references(() => orderItems.id),
    lineNo: integer("line_no").notNull(),
    goodsName: varchar("goods_name", { length: 64 }).notNull(),
    quantity: integer("quantity").notNull(),
    amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_adjustment_item").on(t.adjustmentId, t.orderItemId),
    index("idx_order_adjustment_items_adjustment").on(t.adjustmentId),
    index("idx_order_adjustment_items_order_item").on(t.orderItemId),
  ],
);

export type OrderAdjustmentRow = typeof orderAdjustments.$inferSelect;
export type NewOrderAdjustmentRow = typeof orderAdjustments.$inferInsert;
export type OrderAdjustmentItemRow = typeof orderAdjustmentItems.$inferSelect;
export type NewOrderAdjustmentItemRow = typeof orderAdjustmentItems.$inferInsert;
