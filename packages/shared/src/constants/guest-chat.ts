/**
 * 顾客桌台聊天契约常量（H5 / 小程序 / 员工 App / 后端共用，单一事实源）。
 * 设计依据：docs/design/2026-12-22-顾客扫码聊天与门店接待设计.md §5–§6。
 *
 * 线程 = table_session（不建群表、不建成员表）；顾客只看到本桌线程。
 */

export const GUEST_CHAT_KINDS = ["TEXT", "IMAGE"] as const;
export type GuestChatKind = (typeof GUEST_CHAT_KINDS)[number];

export const GUEST_CHAT_SENDER_TYPES = ["GUEST", "STAFF", "SYSTEM"] as const;
export type GuestChatSenderType = (typeof GUEST_CHAT_SENDER_TYPES)[number];

/** 单条文本消息最大字数（trim 后） */
export const GUEST_CHAT_CONTENT_MAX = 500;
/** 单张图片最大字节数（客户端先压缩再上传） */
export const GUEST_CHAT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** 允许的图片 MIME（拒绝 SVG / GIF / 可执行内容） */
export const GUEST_CHAT_MEDIA_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
export type GuestChatMediaMime = (typeof GUEST_CHAT_MEDIA_MIMES)[number];

/** 历史分页：默认条数与单页上限 */
export const GUEST_CHAT_PAGE_SIZE_DEFAULT = 30;
export const GUEST_CHAT_PAGE_SIZE_MAX = 50;

/** 幂等键长度上限；顾客端前缀 `c:`，员工端前缀 `s:`（前缀仅约定，不在服务端强校验） */
export const GUEST_CHAT_CLIENT_MSG_ID_MAX = 64;

/** 默认每日 sweep 时间：Asia/Shanghai 04:00（只清已结束/已废弃会话，活跃桌台豁免） */
export const GUEST_CHAT_DEFAULT_SWEEP_CRON = "0 4 * * *";
/** Redis 中桌台会话/消息键的兜底 TTL（秒，48 小时；每次读写滑动刷新） */
export const GUEST_CHAT_REDIS_TTL_SECONDS = 48 * 60 * 60;

/** 门店咨询线程无消息滑动 TTL（秒，30 天）：跨天订座咨询不随桌聊 48 小时过期 */
export const STORE_INQUIRY_REDIS_TTL_SECONDS = 30 * 24 * 60 * 60;

/** 聊天线程作用域：TABLE=扫码桌台会话（默认），STORE=门店咨询（不占桌、不随桌关闭） */
export const GUEST_CHAT_SCOPES = ["TABLE", "STORE"] as const;
export type GuestChatScope = (typeof GUEST_CHAT_SCOPES)[number];
/** 媒体状态：已上传待绑定消息 / 已绑定消息 */
export const GUEST_CHAT_MEDIA_STATUSES = ["PENDING", "ATTACHED"] as const;
export type GuestChatMediaStatus = (typeof GUEST_CHAT_MEDIA_STATUSES)[number];
/** 线程状态（门店页「接待中 / 已结束」分段） */
export const GUEST_CHAT_THREAD_STATES = ["ACTIVE", "CLOSED"] as const;
export type GuestChatThreadState = (typeof GUEST_CHAT_THREAD_STATES)[number];
/** 推送深链前缀：/guest-chat/[sessionId] */
export const GUEST_CHAT_ROUTE_PREFIX = "/guest-chat/";
/** 员工端「门店咨询」对话深链前缀（与桌聊对话分开路由，App 据此强制以 INQUIRY 通道打开） */
export const STORE_INQUIRY_ROUTE_PREFIX = "/guest-chat-inquiry/";
/** 顾客等待回复推送类型（仅远程推送 + App 内提示，不写 notifications 通知中心） */
export const GUEST_CHAT_PUSH_TYPE = "GUEST_CHAT_WAITING" as const;

/** 顾客端聊天接口路径（挂在 /api/v1/consumer 下；员工端路由见设计 §6.2） */
export const GUEST_CHAT_API_PATHS = Object.freeze({
  state: "/consumer/chat",
  messages: "/consumer/chat/messages",
  media: "/consumer/chat/media",
} as const);

/** 门店咨询接口路径（挂在 /api/v1/consumer 下；需门店咨询令牌） */
export const STORE_INQUIRY_API_PATHS = Object.freeze({
  threads: "/consumer/store-chat/threads",
  state: "/consumer/store-chat",
  messages: "/consumer/store-chat/messages",
  media: "/consumer/store-chat/media",
} as const);

/** 员工端门店咨询接口路径（挂在 /api/v1/chat/guest/inquiry 下） */
export const STORE_INQUIRY_STAFF_API_PATHS = Object.freeze({
  overview: "/chat/guest/overview",
  messages: "/chat/guest/inquiry/messages",
  read: "/chat/guest/inquiry/read",
  media: "/chat/guest/inquiry/media",
} as const);