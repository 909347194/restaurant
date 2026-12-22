/** auth 模块 Drizzle 表定义：refresh token 会话（存哈希，不存明文）。 */
import { index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";

export const refreshTokens = pgTable(
  "refresh_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    /** 会话家族：登录时新建，刷新时沿用；重放检测触发时吊销整个家族 */
    familyId: uuid("family_id").notNull(),
    tokenVersion: integer("token_version").notNull(),
    /** 登录客户端来源（web / desktop-cashier）：决定该会话家族签发的 access token 是否带来源标记 */
    client: text("client").notNull().default("web"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_refresh_tokens_employee").on(t.employeeId),
    index("idx_refresh_tokens_expires").on(t.expiresAt),
  ],
);

export type RefreshTokenRow = typeof refreshTokens.$inferSelect;
export type NewRefreshTokenRow = typeof refreshTokens.$inferInsert;
