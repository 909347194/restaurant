/** order 模块 Drizzle 表定义：订单头 + 订单行快照。 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { consumerMembers } from "../consumer/consumer.table.js";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

/** 订单头：状态机 CREATED→PAID→COMPLETED，另 CANCELLED；总额落库定值 */
export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderNo: varchar("order_no", { length: 32 }).notNull().unique(),
    storeId: uuid("store_id").notNull().references(() => stores.id),
    status: varchar("status", { length: 16 }).notNull().default("CREATED"),
    dineType: varchar("dine_type", { length: 16 }).notNull().default("DINE_IN"),
    tableNo: varchar("table_no", { length: 16 }),
    /** 挂接的桌台会话（外键由迁移 0020 保证同店；外带单/历史订单为空） */
    tableSessionId: uuid("table_session_id"),
    totalAmount: numeric("total_amount", { precision: 10, scale: 2 }).notNull(),
    /** 下单员工；顾客扫码/小程序自助下单为 null（迁移 0026） */
    createdBy: uuid("created_by").references(() => employees.id),
    /** 订单业务来源：STAFF / CUSTOMER_QR / CUSTOMER_MINI（迁移 0026）；不是写入来源端 WRITE_SOURCE */
    source: varchar("source", { length: 16 }).notNull().default("STAFF"),
    /** 顾客匿名标识（仅顾客单有值，无个人身份含义） */
    guestId: uuid("guest_id"),
    /** 下单会员（登录后通过会话令牌 mid 写入；游客单为空，迁移 0035） */
    memberId: uuid("member_id").references(() => consumerMembers.id, { onDelete: "set null" }),
    /** 顾客客户端平台来源（WECHAT_MINI / H5 等，仅登录后顾客单写入；迁移 0035） */
    clientPlatform: varchar("client_platform", { length: 16 }),
    /** 顾客提交幂等键（同一门店内唯一），员工单为空 */
    clientRequestId: varchar("client_request_id", { length: 64 }),
    remark: varchar("remark", { length: 200 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    /** 收款审计：历史已收款订单可能没有记录，如实保留 null，不回填编造值 */
    paymentMethod: varchar("payment_method", { length: 16 }),
    paidBy: uuid("paid_by").references(() => employees.id),
    paidByName: varchar("paid_by_name", { length: 32 }),
    receivedAmount: numeric("received_amount", { precision: 10, scale: 2 }),
    changeAmount: numeric("change_amount", { precision: 10, scale: 2 }),
    /** 渠道交易流水号（迁移 0068）：微信/支付宝/银行卡等非现金收款的渠道凭证号，供日结对账 */
    channelTxnNo: varchar("channel_txn_no", { length: 64 }),
    preparingAt: timestamp("preparing_at", { withTimezone: true }),
    /** 等叫开始时间（迁移 0064）：非空且 calledAt 为空=后厨暂不做 */
    holdAt: timestamp("hold_at", { withTimezone: true }),
    /** 叫起时间（迁移 0064）：叫起后写入，KDS 等待时长从此起算 */
    calledAt: timestamp("called_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    /** 取消原因（仅 CANCELLED 单有值；迁移 0022） */
    cancelReason: varchar("cancel_reason", { length: 200 }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_orders_store").on(t.storeId),
    index("idx_orders_table_session").on(t.tableSessionId),
    index("idx_orders_status").on(t.status),
    index("idx_orders_created_at").on(t.createdAt),
    index("idx_orders_member_created").on(t.memberId, t.createdAt),
    uniqueIndex("uq_orders_client_request")
      .on(t.storeId, t.clientRequestId)
      .where(sql`${t.clientRequestId} is not null`),
    check("chk_orders_status", sql`${t.status} in ('CREATED','PAID','PREPARING','COMPLETED','CANCELLED')`),
    check("chk_orders_source", sql`${t.source} in ('STAFF','CUSTOMER_QR','CUSTOMER_MINI')`),
    check(
      "chk_orders_client_platform",
      sql`${t.clientPlatform} is null or ${t.clientPlatform} in ('H5','WECHAT_MINI','ALIPAY_MINI','DOUYIN_MINI')`,
    ),
    check("chk_orders_dine_type", sql`${t.dineType} in ('DINE_IN','TAKEOUT')`),
    check(
      "chk_orders_payment_method",
      sql`${t.paymentMethod} is null or ${t.paymentMethod} in ('CASH','WECHAT','ALIPAY','CARD','OTHER')`,
    ),
    check("chk_orders_received_amount", sql`${t.receivedAmount} is null or ${t.receivedAmount} >= 0`),
    check("chk_orders_change_amount", sql`${t.changeAmount} is null or ${t.changeAmount} >= 0`),
  ],
);

/** 订单行快照：名称/单价/计价口径/金额写死，不随商品主数据变化 */
export const orderItems = pgTable(
  "order_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
    lineNo: integer("line_no").notNull(),
    /** 溯源字段：无外键，商品删除后订单行仍完整 */
    storeGoodsId: uuid("store_goods_id"),
    goodsId: uuid("goods_id"),
    goodsName: varchar("goods_name", { length: 64 }).notNull(),
    unitPrice: numeric("unit_price", { precision: 10, scale: 2 }).notNull(),
    pricingType: varchar("pricing_type", { length: 16 }).notNull(),
    unit: varchar("unit", { length: 16 }).notNull(),
    quantity: integer("quantity").notNull().default(1),
    weight: numeric("weight", { precision: 10, scale: 3 }),
    lineAmount: numeric("line_amount", { precision: 10, scale: 2 }).notNull(),
    remark: varchar("remark", { length: 100 }),
    /** 二期快照：规格与选项写死下单时口径，溯源 ID 无外键 */
    skuId: uuid("sku_id"),
    skuName: varchar("sku_name", { length: 32 }),
    skuPriceAdjust: numeric("sku_price_adjust", { precision: 10, scale: 2 }).notNull().default("0"),
    modifiersSnapshot: jsonb("modifiers_snapshot").notNull().default([]),
    /** 未收款划菜（迁移 0025）：快照原值不动，另记已退数量/金额；有效量额 = 原值 - 已退 */
    voidedQuantity: integer("voided_quantity").notNull().default(0),
    voidedAmount: numeric("voided_amount", { precision: 10, scale: 2 }).notNull().default("0"),
    voidReason: varchar("void_reason", { length: 200 }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedByName: varchar("voided_by_name", { length: 32 }),
    /** 上菜时间戳（迁移 0063）：与订单状态机正交；null=未上桌 */
    servedAt: timestamp("served_at", { withTimezone: true }),
    /** 上菜操作人（员工 ID + 姓名快照；员工删除后 ID 置空、姓名仍留痕） */
    servedBy: uuid("served_by").references(() => employees.id, { onDelete: "set null" }),
    servedByName: varchar("served_by_name", { length: 32 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_order_items_line").on(t.orderId, t.lineNo),
    index("idx_order_items_order").on(t.orderId),
    check("chk_order_items_pricing_type", sql`${t.pricingType} in ('FIXED','WEIGHTED')`),
    check("chk_order_items_voided_qty", sql`${t.voidedQuantity} >= 0 and ${t.voidedQuantity} <= ${t.quantity}`),
    check("chk_order_items_voided_amount", sql`${t.voidedAmount} >= 0 and ${t.voidedAmount} <= ${t.lineAmount}`),
  ],
);

export type OrderRow = typeof orders.$inferSelect;
export type NewOrderRow = typeof orders.$inferInsert;
export type OrderItemRow = typeof orderItems.$inferSelect;
export type NewOrderItemRow = typeof orderItems.$inferInsert;
