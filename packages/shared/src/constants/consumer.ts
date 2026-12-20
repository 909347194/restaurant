/**
 * 顾客扫码点单（web-consumer）常量：前后端与两个壳的唯一口径。
 * 设计文档：docs/design/2026-12-20-顾客扫码点单web-consumer设计.md
 */

/** 门店顾客点单配置默认值（默认关闭，逐店显式开启） */
export const STORE_CONSUMER_SETTINGS_DEFAULTS = Object.freeze({
  orderingEnabled: false,
  acceptingOrders: true,
  allowSelfOpen: true,
  announcement: null as string | null,
  themePreset: "CLASSIC" as const,
});

/** 门店级顾客端主题预设（多门店可各自选风格；壳层映射为 CSS 变量） */
export const CONSUMER_THEME_PRESETS = ["CLASSIC", "TEA", "COFFEE", "BISTRO"] as const;
export type ConsumerThemePreset = (typeof CONSUMER_THEME_PRESETS)[number];
export const CONSUMER_THEME_PRESET_LABELS = Object.freeze({
  CLASSIC: "经典暖红",
  TEA: "茶韵墨绿",
  COFFEE: "咖啡深绿",
  BISTRO: "小馆炭橙",
} as const);

/** 顾客游客令牌有效期（秒）：覆盖一顿正餐 + 加菜；会话结束由服务端状态校验兜底 */
export const CONSUMER_GUEST_TOKEN_TTL_SECONDS = 4 * 60 * 60;

/** 购物车行数与备注上限（与订单行 remark 100 字对齐） */
export const CONSUMER_CART_REMARK_MAX_LENGTH = 100;
export const CONSUMER_CART_MAX_QUANTITY = 99;
export const CONSUMER_ORDER_REMARK_MAX_LENGTH = 200;

/** 顾客端订单状态文案（顾客视角，不是员工收款视角） */
export const CONSUMER_ORDER_STATUS_LABELS = Object.freeze({
  CREATED: "已下单",
  PAID: "已收款",
  PREPARING: "制作中",
  COMPLETED: "已完成",
  CANCELLED: "已取消",
} as const);

/** 顾客端桌会话状态文案 */
export const CONSUMER_SESSION_STATUS_LABELS = Object.freeze({
  OPEN: "用餐中",
  SETTLED: "已结账，待清台",
  CLOSED: "已结束",
  ABANDONED: "已结束",
} as const);

/** 称重菜在顾客端不开放自助下单（展示但引导找服务员） */
export const CONSUMER_WEIGHTED_ITEM_REASON = "称重菜请找服务员点单";