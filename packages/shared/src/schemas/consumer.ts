import { z } from "zod";
import {
  AUTH_PROVIDERS,
  CONSUMER_BRAND_URL_MAX_LENGTH,
  CONSUMER_CART_MAX_QUANTITY,
  CONSUMER_CART_REMARK_MAX_LENGTH,
  CONSUMER_CLIENT_PLATFORMS,
  CONSUMER_MEMBER_STATUSES,
  CONSUMER_HERO_TITLE_MAX_LENGTH,
  CONSUMER_ORDER_REMARK_MAX_LENGTH,
  CONSUMER_TEMPLATE_KEYS,
  CONSUMER_THEME_PRESETS,
} from "../constants/consumer.js";
import { KITCHEN_PRINT_TIMINGS } from "../constants/print.js";
import { ORDER_SOURCES, PAYMENT_METHODS } from "../constants/order.js";
import { ORDER_ADJUSTMENT_TYPES } from "../constants/order-adjustment.js";
import { OPTION_GROUP_SELECT_MODES } from "../constants/goods-option.js";
import { GOODS_PRICING_TYPES, STORE_GOODS_STATUSES } from "../constants/org.js";
import { dishSaleWindowSchema } from "./dish.js";
import {
  TABLE_SESSION_PARTY_SIZE_MAX,
  TABLE_SESSION_PARTY_SIZE_MIN,
  TABLE_SESSION_STATUSES,
} from "../constants/table-session.js";

// ---------- 门店顾客点单配置（管理端 / desktop 读写） ----------

const consumerBrandUrlSchema = z
  .string()
  .trim()
  .max(CONSUMER_BRAND_URL_MAX_LENGTH, "图片地址过长")
  .url("图片地址格式不正确")
  .refine((v) => /^https?:\/\//i.test(v), "图片地址需使用 http(s) 链接");

export const storeConsumerSettingsSchema = z.object({
  storeId: z.string(),
  orderingEnabled: z.boolean(),
  acceptingOrders: z.boolean(),
  allowSelfOpen: z.boolean(),
  /** 门店咨询开关：开启后顾客未扫码也能“联系门店” */
  inquiryEnabled: z.boolean(),
  announcement: z.string().nullable(),
  themePreset: z.enum(CONSUMER_THEME_PRESETS),
  templateKey: z.enum(CONSUMER_TEMPLATE_KEYS),
  logoUrl: z.string().nullable(),
  coverUrl: z.string().nullable(),
  heroTitle: z.string().nullable(),
  accentColor: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type StoreConsumerSettings = z.infer<typeof storeConsumerSettingsSchema>;

export const updateStoreConsumerSettingsSchema = z
  .object({
    orderingEnabled: z.boolean().optional(),
    acceptingOrders: z.boolean().optional(),
    allowSelfOpen: z.boolean().optional(),
    inquiryEnabled: z.boolean().optional(),
    announcement: z.string().trim().max(200, "公告最多 200 字").nullable().optional(),
    themePreset: z.enum(CONSUMER_THEME_PRESETS).optional(),
    templateKey: z.enum(CONSUMER_TEMPLATE_KEYS).optional(),
    logoUrl: consumerBrandUrlSchema.nullable().optional(),
    coverUrl: consumerBrandUrlSchema.nullable().optional(),
    heroTitle: z
      .string()
      .trim()
      .max(CONSUMER_HERO_TITLE_MAX_LENGTH, `主标题最多 ${CONSUMER_HERO_TITLE_MAX_LENGTH} 字`)
      .nullable()
      .optional(),
    accentColor: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/, "强调色需为 #RRGGBB 格式")
      .nullable()
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "至少修改一项" });
export type UpdateStoreConsumerSettingsInput = z.infer<typeof updateStoreConsumerSettingsSchema>;

/** 已发布配置快照（用于总部发布记录与回滚；不含 storeId/updatedAt 等元信息） */
export const consumerSettingsSnapshotSchema = storeConsumerSettingsSchema.omit({
  storeId: true,
  updatedAt: true,
});
export type ConsumerSettingsSnapshot = z.infer<typeof consumerSettingsSnapshotSchema>;

export const CONSUMER_SETTINGS_REVISION_SOURCES = ["HQ", "STORE", "ROLLBACK"] as const;
export type ConsumerSettingsRevisionSource = (typeof CONSUMER_SETTINGS_REVISION_SOURCES)[number];

export const consumerSettingsRevisionSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  version: z.number().int(),
  snapshot: consumerSettingsSnapshotSchema,
  source: z.enum(CONSUMER_SETTINGS_REVISION_SOURCES),
  operatorName: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: z.string(),
});
export type ConsumerSettingsRevision = z.infer<typeof consumerSettingsRevisionSchema>;

export const rollbackStoreConsumerSettingsSchema = z.object({
  revisionId: z.string().uuid("版本 ID 须为 UUID"),
});
export type RollbackStoreConsumerSettingsInput = z.infer<
  typeof rollbackStoreConsumerSettingsSchema
>;

// ---------- 公开门店 / 桌台 ----------

export const consumerStorePublicSchema = z.object({
  id: z.string(),
  name: z.string(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  businessHours: z.string().nullable(),
  /** 门店是否开放顾客扫码点单（关闭时仅展示门店信息，不引导点单） */
  orderingEnabled: z.boolean(),
  /** 门店是否开启“联系门店”售前咨询 */
  inquiryEnabled: z.boolean().default(false),
  themePreset: z.enum(CONSUMER_THEME_PRESETS),
  templateKey: z.enum(CONSUMER_TEMPLATE_KEYS),
  logoUrl: z.string().nullable(),
  coverUrl: z.string().nullable(),
  heroTitle: z.string().nullable(),
  accentColor: z.string().nullable(),
  announcement: z.string().nullable(),
});
export type ConsumerStorePublic = z.infer<typeof consumerStorePublicSchema>;

export const consumerTablePublicSchema = z.object({
  id: z.string(),
  name: z.string(),
  zone: z.string().nullable(),
  capacity: z.number().int(),
});
export type ConsumerTablePublic = z.infer<typeof consumerTablePublicSchema>;

// ---------- 顾客端会话 / 订单读模型 ----------

export const consumerSessionSettingsSchema = z.object({
  acceptingOrders: z.boolean(),
  announcement: z.string().nullable(),
  orderTiming: z.enum(KITCHEN_PRINT_TIMINGS),
});
export type ConsumerSessionSettings = z.infer<typeof consumerSessionSettingsSchema>;

export const consumerOrderItemSchema = z.object({
  id: z.string(),
  goodsName: z.string(),
  skuName: z.string().nullable(),
  optionNames: z.array(z.string()),
  /** 计价口径：称重菜 weight 为空且 lineAmount 为 0 表示「待服务员称重计价」 */
  pricingType: z.enum(GOODS_PRICING_TYPES).default("FIXED"),
  unit: z.string().default("份"),
  weight: z.number().nullable().default(null),
  quantity: z.number().int(),
  effectiveQuantity: z.number().int(),
  voidedQuantity: z.number().int(),
  unitPrice: z.number(),
  lineAmount: z.number(),
  effectiveAmount: z.number(),
  remark: z.string().nullable(),
});
export type ConsumerOrderItem = z.infer<typeof consumerOrderItemSchema>;

export const consumerOrderAdjustmentSchema = z.object({
  type: z.enum(ORDER_ADJUSTMENT_TYPES),
  amount: z.number(),
});
export type ConsumerOrderAdjustment = z.infer<typeof consumerOrderAdjustmentSchema>;

export const consumerOrderSchema = z.object({
  orderId: z.string(),
  orderNo: z.string(),
  roundNo: z.number().int(),
  isAddOn: z.boolean(),
  status: z.enum(["CREATED", "PAID", "PREPARING", "COMPLETED", "CANCELLED"]),
  totalAmount: z.number(),
  adjustmentAmount: z.number(),
  netAmount: z.number(),
  paidAmount: z.number(),
  unpaidAmount: z.number(),
  paymentMethod: z.enum(PAYMENT_METHODS).nullable(),
  source: z.enum(ORDER_SOURCES),
  remark: z.string().nullable(),
  createdAt: z.string(),
  paidAt: z.string().nullable(),
  /** 等叫开始时间：非空且 calledAt 为空=后厨暂不做；历史订单可缺省 */
  holdAt: z.string().nullable().optional(),
  /** 叫起时间：员工叫起后写入，后厨开始制作 */
  calledAt: z.string().nullable().optional(),
  items: z.array(consumerOrderItemSchema),
  adjustments: z.array(consumerOrderAdjustmentSchema),
});
export type ConsumerOrder = z.infer<typeof consumerOrderSchema>;

export const consumerSessionTotalsSchema = z.object({
  orderCount: z.number().int(),
  totalAmount: z.number(),
  adjustmentAmount: z.number(),
  netAmount: z.number(),
  paidAmount: z.number(),
  unpaidAmount: z.number(),
});
export type ConsumerSessionTotals = z.infer<typeof consumerSessionTotalsSchema>;

export const consumerSessionSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  tableName: z.string(),
  zone: z.string().nullable(),
  status: z.enum(TABLE_SESSION_STATUSES),
  partySize: z.number().int(),
  openedAt: z.string(),
  settledAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  store: consumerStorePublicSchema,
  settings: consumerSessionSettingsSchema,
  totals: consumerSessionTotalsSchema,
  orders: z.array(consumerOrderSchema),
});
export type ConsumerSession = z.infer<typeof consumerSessionSchema>;

// ---------- 扫码解析（公开接口） ----------

export const consumerQrResolveSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  tableId: z.string().uuid("桌台 ID 须为 UUID"),
  signature: z.string().min(1, "缺少桌码签名").max(128),
  partySize: z
    .number()
    .int("人数须为整数")
    .min(TABLE_SESSION_PARTY_SIZE_MIN, "人数至少 1 人")
    .max(TABLE_SESSION_PARTY_SIZE_MAX, "人数超出上限")
    .optional(),
  /** 客户端平台：缺省按 H5 兼容既有网页端点单；小程序传 WECHAT_MINI 等 */
  clientPlatform: z.enum(CONSUMER_CLIENT_PLATFORMS).optional(),
});
export type ConsumerQrResolveInput = z.infer<typeof consumerQrResolveSchema>;

export const consumerSessionPartySizeUpdateSchema = z.object({
  partySize: z
    .number()
    .int("人数须为整数")
    .min(TABLE_SESSION_PARTY_SIZE_MIN, "人数至少 1 人")
    .max(TABLE_SESSION_PARTY_SIZE_MAX, "人数超出上限"),
});
export type ConsumerSessionPartySizeUpdateInput = z.infer<
  typeof consumerSessionPartySizeUpdateSchema
>;

const consumerAnalyticsPropsSchema = z
  .record(z.unknown())
  .refine((props) => Object.keys(props).length <= 20, {
    message: "事件属性字段最多 20 个",
  })
  .refine(
    (props) =>
      Object.keys(props).every((key) => /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(key)),
    { message: "事件属性名只允许字母、数字与下划线，且以字母开头" },
  )
  .refine((props) => JSON.stringify(props).length <= 1024, {
    message: "事件属性内容过长",
  });

export const consumerAnalyticsEventSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/, "事件名只允许小写字母、数字与下划线"),
  platform: z.enum(CONSUMER_CLIENT_PLATFORMS).optional(),
  props: consumerAnalyticsPropsSchema.optional(),
  at: z.string().datetime().optional(),
});
export type ConsumerAnalyticsEvent = z.infer<typeof consumerAnalyticsEventSchema>;

export const consumerAnalyticsBatchSchema = z.object({
  events: z.array(consumerAnalyticsEventSchema).min(1).max(20),
});
export type ConsumerAnalyticsBatchInput = z.infer<typeof consumerAnalyticsBatchSchema>;

export const consumerAnalyticsBatchResultSchema = z.object({
  accepted: z.number().int(),
});
export type ConsumerAnalyticsBatchResult = z.infer<typeof consumerAnalyticsBatchResultSchema>;

export const consumerQrResolveResultSchema = z.discriminatedUnion("needPartySize", [
  z.object({
    needPartySize: z.literal(true),
    store: consumerStorePublicSchema,
    table: consumerTablePublicSchema,
  }),
  z.object({
    needPartySize: z.literal(false),
    guestToken: z.string(),
    guestId: z.string(),
    expiresAt: z.string(),
    created: z.boolean(),
    session: consumerSessionSchema,
  }),
]);
export type ConsumerQrResolveResult = z.infer<typeof consumerQrResolveResultSchema>;

// ---------- 员工代客点单：换票兑换 ----------

/**
 * 兑换员工换票：H5 `/entry?ticket=` 打开后立刻用 ticket 换游客凭证。
 * ticket 一次性 + 120 秒有效，换完即作废（服务端按 jti 记已用）。
 */
export const consumerEntryExchangeInputSchema = z.object({
  ticket: z.string().min(10, "换票凭证无效"),
});
export type ConsumerEntryExchangeInput = z.infer<typeof consumerEntryExchangeInputSchema>;

/**
 * 兑换结果：拿到与顾客扫码同一套游客凭证，但多了「代客员工」身份。
 * scope 目前只有 DINE_IN（打包外带是下一步）；H5 据此决定跳到哪个点单路由。
 */
export const consumerEntryExchangeResultSchema = z.object({
  scope: z.literal("DINE_IN"),
  storeId: z.string(),
  storeName: z.string(),
  sessionId: z.string(),
  /** 代客员工姓名快照（H5 页头可显示「服务员代点 · 张三」） */
  operatorName: z.string(),
  guestToken: z.string(),
  guestId: z.string(),
  expiresAt: z.string(),
  /** H5 站内相对路径：兑换成功直接 replace 到这里，App 不解析 H5 路由 */
  enterPath: z.string(),
});
export type ConsumerEntryExchangeResult = z.infer<typeof consumerEntryExchangeResultSchema>;

// ---------- 菜单 ----------

export const consumerMenuSkuSchema = z.object({
  id: z.string(),
  name: z.string(),
  priceAdjust: z.number(),
});
export type ConsumerMenuSku = z.infer<typeof consumerMenuSkuSchema>;

export const consumerMenuOptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  priceAdjust: z.number(),
});
export type ConsumerMenuOption = z.infer<typeof consumerMenuOptionSchema>;

export const consumerMenuOptionGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  selectMode: z.enum(OPTION_GROUP_SELECT_MODES),
  required: z.boolean(),
  options: z.array(consumerMenuOptionSchema),
});
export type ConsumerMenuOptionGroup = z.infer<typeof consumerMenuOptionGroupSchema>;

export const consumerMenuItemSchema = z.object({
  storeGoodsId: z.string(),
  goodsId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  imageUrl: z.string().nullable(),
  categoryId: z.string().nullable(),
  pricingType: z.enum(GOODS_PRICING_TYPES),
  unit: z.string(),
  price: z.number(),
  status: z.enum(STORE_GOODS_STATUSES),
  soldOut: z.boolean(),
  /** 顾客端是否可自助加购：仅售罄不可点；称重菜可下单，金额由员工称重录入 */
  orderable: z.boolean(),
  orderableReason: z.string().nullable(),
  /** 本店出品口径说明（顾客可见，仅展示不参与计价；计价分量/规格在 skus） */
  portionNote: z.string().nullable(),
  /** 本店可售时段（顾客可见，由菜单读模型投影） */
  saleWindows: z.array(dishSaleWindowSchema),
  skus: z.array(consumerMenuSkuSchema),
  optionGroups: z.array(consumerMenuOptionGroupSchema),
});
export type ConsumerMenuItem = z.infer<typeof consumerMenuItemSchema>;

export const consumerMenuCategorySchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
  sortOrder: z.number().int(),
});
export type ConsumerMenuCategory = z.infer<typeof consumerMenuCategorySchema>;

export const consumerMenuSchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  categories: z.array(consumerMenuCategorySchema),
  items: z.array(consumerMenuItemSchema),
  version: z.string(),
});
export type ConsumerMenu = z.infer<typeof consumerMenuSchema>;

// ---------- 共享购物车 ----------

export const consumerCartItemSchema = z.object({
  id: z.string(),
  storeGoodsId: z.string(),
  goodsId: z.string().nullable(),
  goodsName: z.string(),
  /** 计价口径与单位：称重菜展示「单价/斤、/千克」，金额待员工称重录入（lineAmount=0） */
  pricingType: z.enum(GOODS_PRICING_TYPES).default("FIXED"),
  unit: z.string().default("份"),
  skuId: z.string().nullable(),
  skuName: z.string().nullable(),
  optionIds: z.array(z.string()),
  optionNames: z.array(z.string()),
  quantity: z.number().int(),
  remark: z.string().nullable(),
  unitPrice: z.number(),
  lineAmount: z.number(),
  available: z.boolean(),
  unavailableReason: z.string().nullable(),
  /**
   * 购物车行添加人归属（按当前请求游客视角）：
   * true=我添加，false=同桌添加，null=未知/多人共同添加（合并后不偏向任何一方）。
   */
  addedBySelf: z.boolean().nullable().optional(),
});
export type ConsumerCartItem = z.infer<typeof consumerCartItemSchema>;

export const consumerCartSchema = z.object({
  sessionId: z.string(),
  version: z.number().int(),
  itemCount: z.number().int(),
  totalAmount: z.number(),
  hasUnavailable: z.boolean(),
  items: z.array(consumerCartItemSchema),
});
export type ConsumerCart = z.infer<typeof consumerCartSchema>;

const opIdSchema = z.string().trim().min(8, "操作标识无效").max(64, "操作标识过长");

export const consumerCartAddSchema = z.object({
  opId: opIdSchema,
  storeGoodsId: z.string().uuid("门店商品 ID 须为 UUID"),
  skuId: z.string().uuid("规格 ID 须为 UUID").optional(),
  optionIds: z.array(z.string().uuid("选项 ID 须为 UUID")).max(30).optional(),
  quantity: z.number().int().min(1).max(CONSUMER_CART_MAX_QUANTITY).default(1),
  remark: z.string().trim().max(CONSUMER_CART_REMARK_MAX_LENGTH).optional(),
});
export type ConsumerCartAddInput = z.infer<typeof consumerCartAddSchema>;

export const consumerCartUpdateSchema = z
  .object({
    opId: opIdSchema,
    quantity: z.number().int().min(1).max(CONSUMER_CART_MAX_QUANTITY).optional(),
    remark: z.string().trim().max(CONSUMER_CART_REMARK_MAX_LENGTH).nullable().optional(),
  })
  .refine((v) => v.quantity !== undefined || v.remark !== undefined, { message: "至少修改一项" });
export type ConsumerCartUpdateInput = z.infer<typeof consumerCartUpdateSchema>;

export const consumerOpIdQuerySchema = z.object({ opId: opIdSchema });

export const consumerSubmitOrderSchema = z.object({
  opId: opIdSchema,
  remark: z.string().trim().max(CONSUMER_ORDER_REMARK_MAX_LENGTH).optional(),
  /** true=稍后上菜（后厨暂不制作）；false=本轮现在上菜（不继承桌台等叫）；不传=桌台已等叫时自动继承 */
  hold: z.boolean().optional(),
});
export type ConsumerSubmitOrderInput = z.infer<typeof consumerSubmitOrderSchema>;

/** 提交订单响应：返回最新一轮订单 + 更新后的会话（前端一次性更新账单） */
export const consumerSubmitOrderResultSchema = z.object({
  order: consumerOrderSchema,
  session: consumerSessionSchema,
});
export type ConsumerSubmitOrderResult = z.infer<typeof consumerSubmitOrderResultSchema>;

// ---------- 会员登录 / 账号令牌 ----------

export const consumerLoginSchema = z.object({
  provider: z.enum(AUTH_PROVIDERS),
  code: z.string().trim().min(1, "缺少登录凭证").max(512, "登录凭证过长"),
});
export type ConsumerLoginInput = z.infer<typeof consumerLoginSchema>;

export const consumerMemberSchema = z.object({
  id: z.string(),
  status: z.enum(CONSUMER_MEMBER_STATUSES),
  nickname: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  createdAt: z.string(),
});
export type ConsumerMember = z.infer<typeof consumerMemberSchema>;

/** 登录结果：账号令牌 +（若携带有效桌会话令牌）重新签发带 mid 的会话令牌 */
export const consumerLoginResultSchema = z.object({
  memberToken: z.string(),
  memberExpiresAt: z.string(),
  member: consumerMemberSchema,
  guestToken: z.string().nullable(),
  guestExpiresAt: z.string().nullable(),
});
export type ConsumerLoginResult = z.infer<typeof consumerLoginResultSchema>;

/** 登出结果：清除会话令牌里的会员绑定后重新签发；无桌会话时为 null */
export const consumerLogoutResultSchema = z.object({
  guestToken: z.string().nullable(),
  guestExpiresAt: z.string().nullable(),
});
export type ConsumerLogoutResult = z.infer<typeof consumerLogoutResultSchema>;

// ---------- 我的订单（会员跨桌历史，账号令牌鉴权） ----------

export const consumerMemberOrdersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});
export type ConsumerMemberOrdersQuery = z.infer<typeof consumerMemberOrdersQuerySchema>;

export const consumerMemberOrderItemSchema = z.object({
  goodsName: z.string(),
  quantity: z.number().int(),
});
export type ConsumerMemberOrderItem = z.infer<typeof consumerMemberOrderItemSchema>;

export const consumerMemberOrderSchema = z.object({
  orderId: z.string(),
  orderNo: z.string(),
  storeId: z.string(),
  storeName: z.string(),
  tableNo: z.string().nullable(),
  status: z.enum(["CREATED", "PAID", "PREPARING", "COMPLETED", "CANCELLED"]),
  totalAmount: z.number(),
  netAmount: z.number(),
  paidAmount: z.number(),
  unpaidAmount: z.number(),
  paymentMethod: z.enum(PAYMENT_METHODS).nullable(),
  source: z.enum(ORDER_SOURCES),
  itemCount: z.number().int(),
  items: z.array(consumerMemberOrderItemSchema),
  createdAt: z.string(),
  paidAt: z.string().nullable(),
});
export type ConsumerMemberOrder = z.infer<typeof consumerMemberOrderSchema>;

export const consumerMemberOrderPageSchema = z.object({
  items: z.array(consumerMemberOrderSchema),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
  hasMore: z.boolean(),
});
export type ConsumerMemberOrderPage = z.infer<typeof consumerMemberOrderPageSchema>;
