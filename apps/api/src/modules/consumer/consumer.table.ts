/** consumer 模块 Drizzle 表定义：门店顾客点单配置 + 同桌共享购物车 + 顾客会员。 */
import { sql } from "drizzle-orm";
import {
  boolean,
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
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";
import { tableSessions } from "../session/table-session.table.js";

/** 顾客会员：跨桌/跨店账号主体；本期不做积分/折扣/储值，昵称头像不主动索取 */
export const consumerMembers = pgTable(
  "consumer_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    status: varchar("status", { length: 16 }).notNull().default("ACTIVE"),
    nickname: varchar("nickname", { length: 64 }),
    avatarUrl: varchar("avatar_url", { length: 500 }),
    /** 预留给 P2 跨平台账号打通 */
    phone: varchar("phone", { length: 20 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  },
  (t) => [check("chk_consumer_members_status", sql`${t.status} in ('ACTIVE','DISABLED')`)],
);

/** 会员第三方身份：同一微信 openid 唯一；不同平台默认独立，不打通 */
export const consumerMemberIdentities = pgTable(
  "consumer_member_identities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    memberId: uuid("member_id")
      .notNull()
      .references(() => consumerMembers.id, { onDelete: "cascade" }),
    provider: varchar("provider", { length: 16 }).notNull(),
    appId: varchar("app_id", { length: 64 }).notNull(),
    openId: varchar("open_id", { length: 128 }).notNull(),
    unionId: varchar("union_id", { length: 128 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_consumer_member_identities_open").on(t.provider, t.appId, t.openId),
    index("idx_consumer_member_identities_member").on(t.memberId),
    check(
      "chk_consumer_member_identities_provider",
      sql`${t.provider} in ('WECHAT','ALIPAY','DOUYIN')`,
    ),
  ],
);

/** 门店级顾客扫码点单配置（未配置的门店读默认值：总开关关闭） */
export const storeConsumerSettings = pgTable("store_consumer_settings", {
  storeId: uuid("store_id")
    .primaryKey()
    .references(() => stores.id, { onDelete: "cascade" }),
  orderingEnabled: boolean("ordering_enabled").notNull().default(false),
  acceptingOrders: boolean("accepting_orders").notNull().default(true),
  allowSelfOpen: boolean("allow_self_open").notNull().default(true),
  announcement: varchar("announcement", { length: 200 }),
  themePreset: varchar("theme_preset", { length: 20 }).notNull().default("CLASSIC"),
  templateKey: varchar("template_key", { length: 20 }).notNull().default("QUICK_ORDER"),
  logoUrl: varchar("logo_url", { length: 500 }),
  coverUrl: varchar("cover_url", { length: 500 }),
  heroTitle: varchar("hero_title", { length: 40 }),
  accentColor: varchar("accent_color", { length: 7 }),
  updatedBy: uuid("updated_by").references(() => employees.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** 门店顾客点单配置发布记录：每次保存/快捷开关/回滚写入全量快照，支持按版本回滚 */
export const storeConsumerSettingsRevisions = pgTable(
  "store_consumer_settings_revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    snapshot: jsonb("snapshot").notNull(),
    source: varchar("source", { length: 16 }).notNull().default("HQ"),
    operatorId: uuid("operator_id").references(() => employees.id, { onDelete: "set null" }),
    operatorName: varchar("operator_name", { length: 64 }),
    note: varchar("note", { length: 200 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_store_consumer_revisions_store_version").on(t.storeId, t.version),
    index("idx_store_consumer_revisions_store_created").on(t.storeId, t.createdAt),
  ],
);

/** 共享购物车头：一个桌会话一份，version 每次变更 +1 */
export const sessionCarts = pgTable("session_carts", {
  sessionId: uuid("session_id")
    .primaryKey()
    .references(() => tableSessions.id, { onDelete: "cascade" }),
  storeId: uuid("store_id")
    .notNull()
    .references(() => stores.id),
  version: integer("version").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** 共享购物车行：只存选择（商品/规格/选项/数量/备注），价格在读取/提交时按当前菜单实时计算 */
export const sessionCartItems = pgTable(
  "session_cart_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessionCarts.sessionId, { onDelete: "cascade" }),
    storeGoodsId: uuid("store_goods_id").notNull(),
    skuId: uuid("sku_id"),
    optionIds: jsonb("option_ids").notNull().default([]),
    quantity: integer("quantity").notNull().default(1),
    remark: varchar("remark", { length: 100 }),
    createdByGuest: uuid("created_by_guest"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_session_cart_items_session").on(t.sessionId),
    check("chk_session_cart_items_qty", sql`${t.quantity} >= 1 and ${t.quantity} <= 999`),
  ],
);

/** 购物车写命令幂等记录：相同 opId 重放直接返回当前购物车 */
export const sessionCartOps = pgTable(
  "session_cart_ops",
  {
    opId: varchar("op_id", { length: 64 }).primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => tableSessions.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_session_cart_ops_session").on(t.sessionId)],
);

/** 顾客呼叫服务员记录：同会话短时间去重，当前 PENDING → 后续员工端可 ACK */
export const consumerServiceRequests = pgTable(
  "consumer_service_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    tableSessionId: uuid("table_session_id")
      .notNull()
      .references(() => tableSessions.id, { onDelete: "cascade" }),
    guestId: uuid("guest_id").notNull(),
    requestType: varchar("request_type", { length: 24 }).notNull().default("CALL_STAFF"),
    note: varchar("note", { length: 80 }),
    status: varchar("status", { length: 16 }).notNull().default("PENDING"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedBy: uuid("acknowledged_by").references(() => employees.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    index("idx_consumer_service_requests_store_status_created").on(
      t.storeId,
      t.status,
      t.createdAt,
    ),
    index("idx_consumer_service_requests_session_created").on(t.tableSessionId, t.createdAt),
    check("chk_consumer_service_requests_type", sql`${t.requestType} in ('CALL_STAFF')`),
    check(
      "chk_consumer_service_requests_status",
      sql`${t.status} in ('PENDING','ACKED','CANCELLED')`,
    ),
  ],
);

/** 顾客端最小埋点事件：不存敏感个人信息，只用于扫码→加购→下单漏斗分析 */
export const consumerAnalyticsEvents = pgTable(
  "consumer_analytics_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventName: varchar("event_name", { length: 64 }).notNull(),
    storeId: uuid("store_id"),
    tableSessionId: uuid("table_session_id"),
    guestId: uuid("guest_id"),
    memberId: uuid("member_id"),
    channel: varchar("channel", { length: 24 }),
    platform: varchar("platform", { length: 24 }),
    props: jsonb("props").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_consumer_analytics_events_created").on(t.createdAt),
    index("idx_consumer_analytics_events_store_created").on(t.storeId, t.createdAt),
    index("idx_consumer_analytics_events_name_created").on(t.eventName, t.createdAt),
  ],
);

export type ConsumerMemberRow = typeof consumerMembers.$inferSelect;
export type NewConsumerMemberRow = typeof consumerMembers.$inferInsert;
export type ConsumerMemberIdentityRow = typeof consumerMemberIdentities.$inferSelect;
export type NewConsumerMemberIdentityRow = typeof consumerMemberIdentities.$inferInsert;
export type StoreConsumerSettingsRow = typeof storeConsumerSettings.$inferSelect;
export type StoreConsumerSettingsRevisionRow = typeof storeConsumerSettingsRevisions.$inferSelect;
export type SessionCartRow = typeof sessionCarts.$inferSelect;
export type SessionCartItemRow = typeof sessionCartItems.$inferSelect;
export type NewSessionCartItemRow = typeof sessionCartItems.$inferInsert;
export type ConsumerServiceRequestRow = typeof consumerServiceRequests.$inferSelect;
export type ConsumerAnalyticsEventRow = typeof consumerAnalyticsEvents.$inferSelect;

/**
 * 换票一次性消费记录：jti 主键，兑换成功即落一行。
 *
 * 用 INSERT ... ON CONFLICT DO NOTHING 的返回行数判「首次/重复」——不需要额外事务锁，
 * 并发重复兑换时数据库只会让一方插成功。行本身会随时间累积，按 consumed_at 保留即可
 * （ticket 只有 120 秒有效，过期行不影响判断，只是留痕）。
 */
export const consumerEntryTicketUses = pgTable(
  "consumer_entry_ticket_uses",
  {
    jti: varchar("jti", { length: 64 }).primaryKey(),
    scope: varchar("scope", { length: 16 }).notNull(),
    staffId: uuid("staff_id").notNull(),
    staffName: varchar("staff_name", { length: 64 }).notNull(),
    storeId: uuid("store_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_consumer_entry_ticket_uses_consumed_at").on(t.consumedAt)],
);
