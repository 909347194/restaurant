/**
 * 顾客扫码点单（web-consumer）常量：前后端与两个壳的唯一口径。
 * 设计文档：docs/design/2026-12-20-顾客扫码点单web-consumer设计.md
 */

/** 门店顾客点单配置默认值（默认关闭，逐店显式开启） */
export const STORE_CONSUMER_SETTINGS_DEFAULTS = Object.freeze({
  orderingEnabled: false,
  acceptingOrders: true,
  allowSelfOpen: true,
  /** 门店咨询（未扫码也能联系门店；默认关闭，管理端逐店开启） */
  inquiryEnabled: false,
  announcement: null as string | null,
  themePreset: "CLASSIC" as const,
  templateKey: "QUICK_ORDER" as const,
  logoUrl: null as string | null,
  coverUrl: null as string | null,
  heroTitle: null as string | null,
  accentColor: null as string | null,
});

/** 门店级顾客端主题预设（多门店可各自选风格；壳层映射为 CSS 变量） */
export const CONSUMER_THEME_PRESETS = [
  "CLASSIC",
  "TEA",
  "COFFEE",
  "BISTRO",
  "BBQ",
  "HOTPOT",
] as const;
export type ConsumerThemePreset = (typeof CONSUMER_THEME_PRESETS)[number];
export const CONSUMER_THEME_PRESET_LABELS = Object.freeze({
  CLASSIC: "经典暖红",
  TEA: "茶韵墨绿",
  COFFEE: "咖啡深绿",
  BISTRO: "小馆炭橙",
  BBQ: "炭火焦糖",
  HOTPOT: "沸腾红汤",
} as const);

/** 业态布局模板：模板代码随 web-consumer 发布，后台只能从已支持列表选择 */
export const CONSUMER_TEMPLATE_KEYS = ["QUICK_ORDER", "GROUP_DINING"] as const;
export type ConsumerTemplateKey = (typeof CONSUMER_TEMPLATE_KEYS)[number];
export const CONSUMER_TEMPLATE_LABELS = Object.freeze({
  QUICK_ORDER: "快捷点单",
  GROUP_DINING: "聚餐点单",
} as const);
export const CONSUMER_TEMPLATE_HINTS = Object.freeze({
  QUICK_ORDER: "横向分类 + 图文列表，适合茶饮、咖啡、快餐等快速决策场景",
  GROUP_DINING: "左侧分类栏 + 大图菜品卡，突出多人聚餐与同桌共享，适合火锅、烤肉、正餐",
} as const);

/** 门店品牌素材与文案上限 */
export const CONSUMER_BRAND_URL_MAX_LENGTH = 500;
export const CONSUMER_HERO_TITLE_MAX_LENGTH = 40;

/** 顾客游客令牌有效期（秒）：覆盖一顿正餐 + 加菜；会话结束由服务端状态校验兜底 */
export const CONSUMER_GUEST_TOKEN_TTL_SECONDS = 4 * 60 * 60;

/**
 * 门店咨询令牌有效期（秒）：未到店咨询可能跨天，且不随桌会话关闭。
 * 仅允许访问本线程的售前咨询接口，不能用于点单或桌会话。
 */
export const CONSUMER_STORE_INQUIRY_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * 员工换票（entry ticket）有效期（秒）：只够 WebView 打开并兑换一次。
 *
 * 为什么这么短：ticket 会进 URL（WebView 历史、可能进日志），有效期压到 2 分钟 + 一次性消费，
 * 泄漏面最小；兑换出来的 guestToken 才是 4 小时的长凭证，且只在 WebView 的 localStorage 里。
 */
export const CONSUMER_ENTRY_TICKET_TTL_SECONDS = 120;

/** 购物车行数与备注上限（与订单行 remark 100 字对齐） */
export const CONSUMER_CART_REMARK_MAX_LENGTH = 100;
export const CONSUMER_CART_MAX_QUANTITY = 99;
export const CONSUMER_ORDER_REMARK_MAX_LENGTH = 200;

/** 首次扫码无会话时前端用于无阻塞开台的默认人数（开台后可在菜单页修改） */
export const CONSUMER_DEFAULT_PARTY_SIZE = 2;

/** 先付款后制作（ON_PAY）门店在顾客端的统一提示文案 */
export const CONSUMER_PAY_AT_CASHIER_NOTICE =
  "本店为先付款后制作：请到前台/收银台付款，付款后后厨开始制作";

/** 顾客端订单状态文案（顾客视角，不是员工收款视角） */
export const CONSUMER_ORDER_STATUS_LABELS = Object.freeze({
  CREATED: "已下单",
  PAID: "已付款",
  PREPARING: "制作中",
  COMPLETED: "已完成",
  CANCELLED: "已取消",
} as const);
export const CONSUMER_WAITING_PAY_LABEL = "待前台付款";

/** 顾客端桌会话状态文案 */
export const CONSUMER_SESSION_STATUS_LABELS = Object.freeze({
  OPEN: "用餐中",
  SETTLED: "已结账，待清台",
  CLOSED: "已结束",
  ABANDONED: "已结束",
} as const);

/** 称重菜顾客可自助下单，但重量/金额不是顾客填写：下单后由员工称重并录入金额 */
export const CONSUMER_WEIGHTED_ITEM_REASON = "称重菜由服务员称重后计价";
/** 称重菜在顾客端显示的待计价占位文案 */
export const CONSUMER_WEIGHTED_PENDING_LABEL = "待服务员称重";
/** 顾客端称重菜下单提示（购物车/确认单/订单明细复用） */
export const CONSUMER_WEIGHTED_ORDER_NOTE = "称重菜按实际称重计价，下单后由服务员录入金额";

/** 顾客登录渠道：P0 仅 WECHAT，其余枚举预留（配置好对应 appid/secret 后才启用） */
export const AUTH_PROVIDERS = ["WECHAT", "ALIPAY", "DOUYIN"] as const;
export type AuthProvider = (typeof AUTH_PROVIDERS)[number];
export const AUTH_PROVIDER_LABELS = Object.freeze({
  WECHAT: "微信",
  ALIPAY: "支付宝",
  DOUYIN: "抖音",
} as const);

/**
 * 顾客壳/客户端平台：写会话令牌 channel 与订单 client_platform。
 * 默认 H5（兼容既有网页端点单）；小程序端传自己的平台值。
 */
export const CONSUMER_CLIENT_PLATFORMS = [
  "H5",
  "WECHAT_MINI",
  "ALIPAY_MINI",
  "DOUYIN_MINI",
] as const;
export type ConsumerClientPlatform = (typeof CONSUMER_CLIENT_PLATFORMS)[number];
export const CONSUMER_DEFAULT_CLIENT_PLATFORM: ConsumerClientPlatform = "H5";

export function isConsumerClientPlatform(value: unknown): value is ConsumerClientPlatform {
  return (
    typeof value === "string" && (CONSUMER_CLIENT_PLATFORMS as readonly string[]).includes(value)
  );
}

/** 会话 channel → 订单 source 映射：只在服务端按令牌 channel 推导，不信任请求体 */
export function consumerOrderSourceForChannel(
  channel: ConsumerClientPlatform,
): "CUSTOMER_QR" | "CUSTOMER_MINI" {
  return channel === "H5" ? "CUSTOMER_QR" : "CUSTOMER_MINI";
}

/** 会员账号令牌有效期（秒）：首页无桌会话也能看跨桌历史订单 */
export const CONSUMER_MEMBER_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

/** 顾客会员状态 */
export const CONSUMER_MEMBER_STATUSES = ["ACTIVE", "DISABLED"] as const;
export type ConsumerMemberStatus = (typeof CONSUMER_MEMBER_STATUSES)[number];

/** 门店咨询页快捷话术：只填入草稿不自动发送，帮助顾客说清订座信息 */
export const STORE_INQUIRY_QUICK_PHRASES = Object.freeze([
  "想咨询订座",
  "今晚还有包间吗？",
  "请问营业时间",
  "请问地址和停车",
]);
