/**
 * 门店群消息表：门店全员群 = 按 store_id 天然派生，不建群表/成员表。
 * 发送人姓名与角色在写入时做快照：员工改名/调岗后历史消息仍按当时身份展示。
 * (store_id, sender_id, client_msg_id) 唯一：弱网重试幂等，同一条消息不会落两遍。
 */
import {
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

export const storeChatMessages = pgTable(
  "store_chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => employees.id),
    senderName: varchar("sender_name", { length: 32 }).notNull(),
    senderRoles: text("sender_roles").array().notNull(),
    /** TEXT / IMAGE；图片消息 content 固定写「[图片]」，预览/摘要直接复用 */
    kind: varchar("kind", { length: 16 }).notNull().default("TEXT"),
    content: varchar("content", { length: 500 }).notNull(),
    /** 图片相对 URL（/uploads/chat/xxx.jpg），文件随 90 天保留期由定时任务清理 */
    imageUrl: varchar("image_url", { length: 500 }),
    imageWidth: integer("image_width"),
    imageHeight: integer("image_height"),
    /** 原图相对 URL（用于长按保存到相册原图；未后台上传完成前为 null，保存回退到压缩图） */
    originalUrl: varchar("original_url", { length: 500 }),
    /** 原图状态：NONE | PENDING | READY（迁移 0056；客户端据此展示明确的原图状态） */
    originalStatus: varchar("original_status", { length: 16 }).notNull().default("NONE"),
    clientMsgId: varchar("client_msg_id", { length: 64 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_store_chat_messages_store_created").on(t.storeId, t.createdAt),
    index("idx_store_chat_messages_created_at").on(t.createdAt),
    uniqueIndex("uq_store_chat_messages_client").on(t.storeId, t.senderId, t.clientMsgId),
  ],
);

export type StoreChatMessageRow = typeof storeChatMessages.$inferSelect;
export type NewStoreChatMessageRow = typeof storeChatMessages.$inferInsert;

/**
 * 门店群已读状态（每人每店一行）：只有「上次已读时间」，没有消息级回执。
 * 未读数由 (store_id, created_at > last_read_at, sender_id <> 我) 现算，不维护计数字段 ——
 * 计数字段一旦和消息表不同步就要靠补偿脚本修，现算永远是对的。
 */
export const storeChatReadStates = pgTable(
  "store_chat_read_states",
  {
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.storeId, t.employeeId] })],
);

export type StoreChatReadStateRow = typeof storeChatReadStates.$inferSelect;
