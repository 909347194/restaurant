/**
 * payable 模块 Drizzle 表定义：供应商主数据 / 应付账款 / 付款记录。
 *
 * 口径：采购单审核入库 → 一条应付（金额 = 采购单合计，归属入库日与门店）；
 * 付款可分次登记，余额 = 应付 − 已付合计，状态由余额推导。
 * 应付不重复进损益：食材成本在审核入库时已计入库存与成本报表。
 */
import { sql } from "drizzle-orm";
import { check, date, index, numeric, pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

export const suppliers = pgTable(
  "suppliers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 64 }).notNull(),
    contactName: varchar("contact_name", { length: 32 }).notNull().default(""),
    phone: varchar("phone", { length: 32 }).notNull().default(""),
    note: varchar("note", { length: 200 }).notNull().default(""),
    /** ACTIVE 合作中 / INACTIVE 已停用（停用不删历史单据与应付） */
    status: varchar("status", { length: 16 }).notNull().default("ACTIVE"),
    createdBy: uuid("created_by").references(() => employees.id),
    createdByName: varchar("created_by_name", { length: 32 }).notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_suppliers_name").on(t.name),
    check("chk_suppliers_status", sql`${t.status} in ('ACTIVE','INACTIVE')`),
  ],
);

export const payables = pgTable(
  "payables",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    supplierId: uuid("supplier_id").references(() => suppliers.id),
    /** 供应商名称快照：主数据改名/停用不影响历史应付 */
    supplierName: varchar("supplier_name", { length: 64 }).notNull().default(""),
    /** 一张采购单只生成一条应付（DB 侧唯一约束，FK 指向 purchase_orders 由迁移建） */
    purchaseOrderId: uuid("purchase_order_id").unique(),
    purchaseOrderNo: varchar("purchase_order_no", { length: 32 }),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    /** 应付发生日 = 采购单审核入库日（北京自然日） */
    bizDate: date("biz_date", { mode: "string" }).notNull(),
    /** UNPAID / PARTIAL / PAID，由已付合计推导 */
    status: varchar("status", { length: 16 }).notNull().default("UNPAID"),
    note: varchar("note", { length: 200 }).notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_payables_store_date").on(t.storeId, t.bizDate),
    index("idx_payables_supplier").on(t.supplierId),
    index("idx_payables_status").on(t.status),
    check("chk_payables_status", sql`${t.status} in ('UNPAID','PARTIAL','PAID')`),
    check("chk_payables_amount", sql`${t.amount} >= 0`),
  ],
);

export const payablePayments = pgTable(
  "payable_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    payableId: uuid("payable_id")
      .notNull()
      .references(() => payables.id, { onDelete: "cascade" }),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    /** BANK / CASH / WECHAT / ALIPAY / OTHER（只记账，不对接支付通道） */
    method: varchar("method", { length: 16 }).notNull().default("BANK"),
    note: varchar("note", { length: 200 }).notNull().default(""),
    operatorId: uuid("operator_id").references(() => employees.id),
    operatorName: varchar("operator_name", { length: 32 }).notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_payable_payments_payable").on(t.payableId, t.paidOn),
    check("chk_payable_payments_amount", sql`${t.amount} > 0`),
    check("chk_payable_payments_method", sql`${t.method} in ('BANK','CASH','WECHAT','ALIPAY','OTHER')`),
  ],
);

export type SupplierRow = typeof suppliers.$inferSelect;
export type NewSupplierRow = typeof suppliers.$inferInsert;
export type PayableRow = typeof payables.$inferSelect;
export type NewPayableRow = typeof payables.$inferInsert;
export type PayablePaymentRow = typeof payablePayments.$inferSelect;
export type NewPayablePaymentRow = typeof payablePayments.$inferInsert;
