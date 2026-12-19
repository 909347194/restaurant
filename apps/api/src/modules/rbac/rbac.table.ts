/** RBAC 配置表：直接授权与角色继承（对应迁移 0022）。 */
import { pgTable, varchar, timestamp, index, primaryKey } from "drizzle-orm/pg-core";

export const rolePermissions = pgTable(
  "role_permissions",
  {
    role: varchar("role", { length: 32 }).notNull(),
    permission: varchar("permission", { length: 64 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.role, t.permission] }),
    idxRole: index("idx_role_permissions_role").on(t.role),
  }),
);

export const roleInherits = pgTable(
  "role_inherits",
  {
    child: varchar("child", { length: 32 }).notNull(),
    parent: varchar("parent", { length: 32 }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.child, t.parent] }),
    idxChild: index("idx_role_inherits_child").on(t.child),
  }),
);
