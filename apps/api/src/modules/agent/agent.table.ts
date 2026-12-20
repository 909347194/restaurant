/** agent 模块 Drizzle 表定义：顾客会话落库（anonymous-first），内部人员不落库。 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { stores } from "../store/store.table.js";

/** 会话头：CUSTOMER 以 guestId 归属，预留 account_id 供未来账号绑定 */
export const agentConversations = pgTable(
  "agent_conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorType: varchar("actor_type", { length: 16 }).notNull(),
    guestId: varchar("guest_id", { length: 64 }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id),
    agentRole: varchar("agent_role", { length: 32 }).notNull(),
    title: varchar("title", { length: 100 }),
    status: varchar("status", { length: 16 }).notNull().default("ACTIVE"),
    accountId: varchar("account_id", { length: 64 }),
    accountType: varchar("account_type", { length: 16 }),
    messageCount: integer("message_count").notNull().default(0),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("chk_agent_conv_actor", sql`${t.actorType} in ('CUSTOMER','EMPLOYEE')`),
    check("chk_agent_conv_status", sql`${t.status} in ('ACTIVE','ARCHIVED')`),
    check(
      "chk_agent_conv_identity",
      sql`(${t.actorType} = 'CUSTOMER' AND (${t.guestId} is not null or ${t.accountId} is not null)) or ${t.actorType} = 'EMPLOYEE'`,
    ),
    index("idx_agent_conv_guest_updated").on(t.guestId, t.updatedAt.desc()),
    index("idx_agent_conv_store_updated").on(t.storeId, t.updatedAt.desc()),
  ],
);

/** 消息明细：一行一条，seq 会话内自增 */
export const agentMessages = pgTable(
  "agent_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => agentConversations.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    role: varchar("role", { length: 16 }).notNull(),
    content: jsonb("content").notNull(),
    toolName: varchar("tool_name", { length: 64 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("chk_agent_msg_role", sql`${t.role} in ('user','assistant','toolResult')`),
    uniqueIndex("uq_agent_msg_seq").on(t.conversationId, t.seq),
    index("idx_agent_msg_conv_seq").on(t.conversationId, t.seq),
  ],
);

export type AgentConversationRow = typeof agentConversations.$inferSelect;
export type NewAgentConversationRow = typeof agentConversations.$inferInsert;
export type AgentMessageRow = typeof agentMessages.$inferSelect;
export type NewAgentMessageRow = typeof agentMessages.$inferInsert;
