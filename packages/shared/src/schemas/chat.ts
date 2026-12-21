import { z } from "zod";

/**
 * 门店群（员工端对讲机式群聊）契约。
 *
 * 业务模型：一个门店天然对应一个「全员群」——不需要建群、拉人、退群，成员 = 本店在职员工，
 * 群随门店自动存在（群 ID 即门店 ID）。因此没有群表/成员表，只有一张消息流水表。
 */
export const STORE_CHAT_CONTENT_MAX = 500;

/** 一条门店群消息（发送人姓名与角色为发送时快照，不随员工改名/调岗漂移） */
export const storeChatMessageSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  senderId: z.string(),
  senderName: z.string(),
  senderRoles: z.array(z.string()),
  content: z.string(),
  clientMsgId: z.string(),
  createdAt: z.string(),
});
export type StoreChatMessage = z.infer<typeof storeChatMessageSchema>;

/** 门店群信息：群名取门店名，成员数为本店在职员工数 */
export const storeChatGroupSchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  memberCount: z.number().int().nonnegative(),
  /** 当前账号能否在本群发言（本店在职员工；总部职能域账号可跨店发言，2026-12-21 定调） */
  canSend: z.boolean(),
});
export type StoreChatGroup = z.infer<typeof storeChatGroupSchema>;

/** 群信息查询：传 storeId 查看指定门店群（总部从群聊列表进入 `/chat/[storeId]`）；不传默认当前账号所属门店 */
export const storeChatGroupQuerySchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
});
export type StoreChatGroupQuery = z.infer<typeof storeChatGroupQuerySchema>;

/** 群聊列表里的「最新一条消息」摘要（群主界面无需整条消息，只要预览/时间/发言人） */
export const storeChatLastMessageSchema = z.object({
  id: z.string(),
  senderName: z.string(),
  senderRoles: z.array(z.string()),
  content: z.string(),
  createdAt: z.string(),
});
export type StoreChatLastMessage = z.infer<typeof storeChatLastMessageSchema>;

/** 群聊列表项：门店群 + 未读数 + 最新消息（总部首页「群聊列表」；门店员工只返回本店 1 条） */
export const storeChatGroupSummarySchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  memberCount: z.number().int().nonnegative(),
  /** 当前账号能否在该群发言（本店在职员工 / 总部职能域 = true；财务白名单外的店不会出现在列表里） */
  canSend: z.boolean(),
  /** 我「上次已读」之后别人发的消息数（无已读基线时为 0，首次打开群聊即建立基线） */
  unreadCount: z.number().int().nonnegative(),
  /** 最新一条消息；空群为 null */
  lastMessage: storeChatLastMessageSchema.nullable(),
});
export type StoreChatGroupSummary = z.infer<typeof storeChatGroupSummarySchema>;

/** 群聊列表响应：items 按最新消息时间倒序（无消息的群排在后面，按门店名）；totalUnread = 各群未读合计（首页角标） */
export const storeChatGroupsSchema = z.object({
  items: z.array(storeChatGroupSummarySchema),
  totalUnread: z.number().int().nonnegative(),
});
export type StoreChatGroups = z.infer<typeof storeChatGroupsSchema>;

/** 发消息：clientMsgId 用于弱网重试幂等（同人同店同 clientMsgId 只落一条） */
export const sendStoreChatMessageSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  content: z
    .string()
    .trim()
    .min(1, "消息不能为空")
    .max(STORE_CHAT_CONTENT_MAX, `消息最长 ${STORE_CHAT_CONTENT_MAX} 字`),
  clientMsgId: z.string().min(8, "clientMsgId 至少 8 位").max(64),
});
export type SendStoreChatMessageInput = z.infer<typeof sendStoreChatMessageSchema>;

/** 拉取最近消息：before 为上一页最早一条的 createdAt（游标向前翻） */
export const listStoreChatMessagesQuerySchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  before: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListStoreChatMessagesQuery = z.infer<typeof listStoreChatMessagesQuerySchema>;

/** 消息列表响应：messages 按时间正序（旧→新），hasMore 表示更早还有没有 */
export const storeChatMessageListSchema = z.object({
  messages: z.array(storeChatMessageSchema),
  hasMore: z.boolean(),
});
export type StoreChatMessageList = z.infer<typeof storeChatMessageListSchema>;

/**
 * 门店群未读（M7）。
 *
 * 口径：不建消息级已读回执（门店群是流水式群聊，只关心「上次看到哪」，一人一行就够），
 * 未读数 = 我「上次已读时间」之后、别人发的消息数（自己的消息永远不算未读）。
 * - storeId 为 null：当前账号没有门店群（总部/财务未绑门店）→ unreadCount 恒为 0，不显示角标；
 * - 还没有已读基线（从没打开过门店群）时 unreadCount 也为 0 —— 不清空「历史消息都算未读」吓人，
 *   首次打开群聊即建立基线，之后离开期间的新消息才累计。
 */
export const storeChatUnreadSchema = z.object({
  storeId: z.string().uuid().nullable(),
  unreadCount: z.number().int().nonnegative(),
});
export type StoreChatUnread = z.infer<typeof storeChatUnreadSchema>;

/** 标记已读到此刻（服务端时间，不信任客户端时钟）：幂等，已读时间只会前进 */
export const markStoreChatReadSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
});
export type MarkStoreChatReadInput = z.infer<typeof markStoreChatReadSchema>;
