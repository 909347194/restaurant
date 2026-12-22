/** operation-log 模块 Drizzle 表定义：通用操作日志（审计留痕，对应迁移 0023）。 */
import { index, jsonb, pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

/** 操作日志：每次关键动作一行；before/after 为语义 JSON 快照（如 {price: 30}）。 */
export const operationLogs = pgTable(
  "operation_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** 门店归属：总部级操作（如 RBAC 配置变更）为 null，故可空 */
    storeId: uuid("store_id").references(() => stores.id),
    action: varchar("action", { length: 24 }).notNull(),
    targetType: varchar("target_type", { length: 24 }).notNull(),
    /** 业务对象 ID：多为 uuid；总部级配置可能是角色码等非 uuid 值 */
    targetId: varchar("target_id", { length: 64 }).notNull(),
    /** 关联业务单号/名称快照（写下时点，不随主数据改名变化） */
    targetLabel: varchar("target_label", { length: 120 }).notNull().default(""),
    /** 变更前语义快照（JSON）；无前值（如首次设置）可空 */
    before: jsonb("before"),
    /** 变更后语义快照（JSON） */
    after: jsonb("after"),
    /** 操作说明/原因（如改价原因、免单理由） */
    reason: varchar("reason", { length: 300 }),
    operatorId: uuid("operator_id").notNull().references(() => employees.id),
    /** 操作人姓名快照：改名不影响历史审计 */
    operatorName: varchar("operator_name", { length: 32 }).notNull(),
    /** 资金复核人（退款/免单双人留痕）；普通动作为空 */
    approverId: uuid("approver_id").references(() => employees.id),
    approverName: varchar("approver_name", { length: 32 }),
    /** 写操作来源端（迁移 0044）：web / desktop-workbench / mobile-app / system；unknown=历史数据 */
    source: varchar("source", { length: 24 }).notNull().default("unknown"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_operation_logs_store").on(t.storeId),
    index("idx_operation_logs_action").on(t.action),
    index("idx_operation_logs_target").on(t.targetType, t.targetId),
    index("idx_operation_logs_created_at").on(t.createdAt),
  ],
);

export type OperationLogRow = typeof operationLogs.$inferSelect;
export type NewOperationLogRow = typeof operationLogs.$inferInsert;
