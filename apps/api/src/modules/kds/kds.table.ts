/** KDS 模块数据库表：内嵌看板一次性换票消费记录。 */
import { index, pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

/**
 * 内嵌看板换票一次性消费记录（jti 主键）。
 * 用 INSERT ... ON CONFLICT DO NOTHING 的返回行数判首次/重复，并发重复兑换只有一方成功；
 * ticket 仅 120 秒有效，历史行按 consumed_at 保留即可。
 */
export const kdsEmbedTicketUses = pgTable(
  "kds_embed_ticket_uses",
  {
    jti: varchar("jti", { length: 64 }).primaryKey(),
    storeId: uuid("store_id").notNull(),
    userId: uuid("user_id").notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_kds_embed_ticket_uses_consumed_at").on(t.consumedAt)],
);
