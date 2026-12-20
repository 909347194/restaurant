/** employee 模块 Drizzle 表定义：员工档案（含登录账户）。 */
import {
  boolean,
  char,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { orgUnits } from "../store/store.table.js";

export const employees = pgTable(
  "employees",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    employeeNo: char("employee_no", { length: 11 }).notNull().unique(),
    name: varchar("name", { length: 32 }).notNull(),
    phone: varchar("phone", { length: 20 }).notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    /** 资金复核 PIN（scrypt 哈希，与登录密码隔离）；退款/免单二次确认用，未设置为空 */
    fundPinHash: text("fund_pin_hash"),
    gender: varchar("gender", { length: 8 }).notNull().default("UNKNOWN"),
    roles: text("roles").array().notNull(),
    /** 老字段：挂具体门店，语义与行为完全不变（优先于 orgUnitId） */
    storeId: uuid("store_id"),
    /** 新字段：挂组织节点（CONCEPT/REGION/STORE），取该节点子树内门店为数据范围 */
    orgUnitId: uuid("org_unit_id").references(() => orgUnits.id, { onDelete: "set null" }),
    /**
     * 总部职能（财务）显式门店白名单：为空表示全店（兼容旧行为），非空表示仅这几家店。
     * 超管不受此限制；仅财务角色使用。写入时校验门店存在且与 storeId/orgUnitId 互斥。
     */
    scopeStoreIds: uuid("scope_store_ids").array(),
    /**
     * 账号级权限例外：角色基线之外额外授予 / 从基线收回的权限码。
     * 有效权限 = (角色有效集 ∪ grants) − revokes；为空表示完全按角色。
     */
    permissionGrants: text("permission_grants").array(),
    permissionRevokes: text("permission_revokes").array(),
    hireDate: date("hire_date").notNull(),
    monthlySalary: numeric("monthly_salary", { precision: 10, scale: 2 }).notNull(),
    /** 工资卡号：AES-256-GCM 密文（v1:...），接口层解密；迁移 0011 已扩到 128 */
    bankCardNo: varchar("bank_card_no", { length: 128 }),
    bankName: varchar("bank_name", { length: 64 }),
    /** 以下为隐私字段（PII）：仅本人/超管/财务可见，脱敏与访问控制见 employee.service.ts */
    wechat: varchar("wechat", { length: 64 }),
    email: varchar("email", { length: 128 }),
    /** 身份证号：AES-256-GCM 密文（v1:...），同 bankCardNo，接口层解密 */
    idCardNo: varchar("id_card_no", { length: 128 }),
    address: varchar("address", { length: 200 }),
    emergencyContactName: varchar("emergency_contact_name", { length: 32 }),
    emergencyContactPhone: varchar("emergency_contact_phone", { length: 20 }),
    remark: text("remark"),
    status: varchar("status", { length: 16 }).notNull().default("ACTIVE"),
    mustChangePassword: boolean("must_change_password").notNull().default(true),
    tokenVersion: integer("token_version").notNull().default(0),
    leftDate: date("left_date"),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_employees_status").on(t.status),
    index("idx_employees_store").on(t.storeId),
    index("idx_employees_org_unit").on(t.orgUnitId),
  ],
);

export type EmployeeRow = typeof employees.$inferSelect;
export type NewEmployeeRow = typeof employees.$inferInsert;
