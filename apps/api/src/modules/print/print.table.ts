/** print 模块 Drizzle 表定义：打印设备 / 打印任务 / 状态流转审计。 */
import { sql } from "drizzle-orm";
import {
  boolean,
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
import { employees } from "../employee/employee.table.js";
import { categories, goods, stores } from "../store/store.table.js";

/** 打印设备：门店 → 常开电脑(clientId) → 打印机(row)。配置存 DB，店外管理端维护。 */
export const printPrinters = pgTable(
  "print_printers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id),
    code: varchar("code", { length: 40 }).notNull(),
    name: varchar("name", { length: 64 }).notNull(),
    kind: varchar("kind", { length: 16 }).notNull(),
    host: varchar("host", { length: 128 }),
    port: integer("port"),
    profile: varchar("profile", { length: 40 }),
    clientId: varchar("client_id", { length: 64 }),
    status: varchar("status", { length: 16 }).notNull().default("ENABLED"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_print_printer_store_code").on(t.storeId, t.code),
    index("idx_print_printers_store").on(t.storeId),
    index("idx_print_printers_client").on(t.clientId),
    check("chk_print_printer_kind", sql`${t.kind} in ('FRONT','KITCHEN','LABEL')`),
    check("chk_print_printer_status", sql`${t.status} in ('ENABLED','DISABLED')`),
  ],
);

/**
 * 打印任务：task_no 全局幂等（客户端本地去重），root_task_id 链接补打链。
 * 状态单向推进；结果未知/失败为终态，只能人工确认或补打。
 */
export const printTasks = pgTable(
  "print_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskNo: varchar("task_no", { length: 48 }).notNull().unique(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id),
    printerId: uuid("printer_id")
      .notNull()
      .references(() => printPrinters.id),
    bizType: varchar("biz_type", { length: 24 }).notNull(),
    bizNo: varchar("biz_no", { length: 48 }).notNull(),
    templateId: varchar("template_id", { length: 64 }).notNull(),
    payload: jsonb("payload").notNull().default({}),
    status: varchar("status", { length: 16 }).notNull().default("PENDING"),
    attempt: integer("attempt").notNull().default(1),
    retryCount: integer("retry_count").notNull().default(0),
    maxRetry: integer("max_retry").notNull().default(3),
    rootTaskId: uuid("root_task_id"),
    lastError: varchar("last_error", { length: 300 }),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    ackAt: timestamp("ack_at", { withTimezone: true }),
    printedAt: timestamp("printed_at", { withTimezone: true }),
    operatorId: uuid("operator_id").references(() => employees.id),
    operatorName: varchar("operator_name", { length: 32 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_print_tasks_store_status").on(t.storeId, t.status),
    index("idx_print_tasks_biz_no").on(t.bizNo),
    index("idx_print_tasks_created_at").on(t.createdAt),
    check(
      "chk_print_task_status",
      sql`${t.status} in ('PENDING','SENT','PRINTED','UNKNOWN','FAILED')`,
    ),
    check("chk_print_task_attempt", sql`${t.attempt} > 0`),
    check("chk_print_task_retry", sql`${t.retryCount} >= 0`),
  ],
);

/** 状态流转审计：from → to + 原因 + 操作人，供补打审批与人工确认追溯。 */
export const printTaskEvents = pgTable(
  "print_task_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => printTasks.id, { onDelete: "cascade" }),
    fromStatus: varchar("from_status", { length: 16 }),
    toStatus: varchar("to_status", { length: 16 }).notNull(),
    reason: varchar("reason", { length: 300 }),
    actor: varchar("actor", { length: 64 }),
    /** 写操作来源端（迁移 0044）：desktop-workbench / web / system 自动流转 */
    source: varchar("source", { length: 24 }).notNull().default("unknown"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_print_task_events_task").on(t.taskId, t.createdAt)],
);

/**
 * 门店打印内容（小票模板）配置：门店级一份，云端保存，入队时快照进任务 payload。
 * 不改历史任务：已创建/补打任务按创建时的快照出纸，保证可追溯。
 */
export const printSettings = pgTable(
  "print_settings",
  {
    storeId: uuid("store_id")
      .primaryKey()
      .references(() => stores.id, { onDelete: "cascade" }),
    headerNote: varchar("header_note", { length: 160 }).notNull().default(""),
    receiptFooter: varchar("receipt_footer", { length: 160 })
      .notNull()
      .default("谢谢惠顾，欢迎再次光临"),
    kitchenFooter: varchar("kitchen_footer", { length: 160 }).notNull().default("请尽快出餐"),
    receiptCopies: integer("receipt_copies").notNull().default(1),
    kitchenCopies: integer("kitchen_copies").notNull().default(1),
    addTicketEnabled: boolean("add_ticket_enabled").notNull().default(true),
    voidTicketEnabled: boolean("void_ticket_enabled").notNull().default(true),
    precheckEnabled: boolean("precheck_enabled").notNull().default(true),
    tableTicketEnabled: boolean("table_ticket_enabled").notNull().default(true),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => employees.id),
  },
  (t) => [
    check("chk_print_settings_receipt_copies", sql`${t.receiptCopies} between 1 and 3`),
    check("chk_print_settings_kitchen_copies", sql`${t.kitchenCopies} between 1 and 3`),
  ],
);

/**
 * 分厨路由规则：分类或单品 → 后厨档口打印机（kind=KITCHEN 的云端设备）。
 * 优先级：单品规则 > 分类规则（沿分类树向上继承最近祖先）> 默认后厨机（最早创建且启用）。
 * 规则指向的设备被停用/删除时入队回退默认后厨机，绝不静默漏单。
 */
export const printRoutingRules = pgTable(
  "print_routing_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    scope: varchar("scope", { length: 16 }).notNull(),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "cascade" }),
    goodsId: uuid("goods_id").references(() => goods.id, { onDelete: "cascade" }),
    printerId: uuid("printer_id")
      .notNull()
      .references(() => printPrinters.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_print_routing_category").on(t.storeId, t.categoryId),
    unique("uq_print_routing_goods").on(t.storeId, t.goodsId),
    index("idx_print_routing_store").on(t.storeId),
  ],
);
export type PrintRoutingRuleRow = typeof printRoutingRules.$inferSelect;

export type PrintPrinterRow = typeof printPrinters.$inferSelect;
export type PrintSettingsRow = typeof printSettings.$inferSelect;
export type NewPrintPrinterRow = typeof printPrinters.$inferInsert;
export type PrintTaskRow = typeof printTasks.$inferSelect;
export type NewPrintTaskRow = typeof printTasks.$inferInsert;
export type PrintTaskEventRow = typeof printTaskEvents.$inferSelect;
export type NewPrintTaskEventRow = typeof printTaskEvents.$inferInsert;
