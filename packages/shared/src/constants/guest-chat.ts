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

/** 顾客端聊天接口路径（挂在 /api/v1/consumer 下；员工端路由见设计 §6.2） */
export const GUEST_CHAT_API_PATHS = Object.freeze({
  state: "/consumer/chat",
  messages: "/consumer/chat/messages",
  media: "/consumer/chat/media",
} as const);