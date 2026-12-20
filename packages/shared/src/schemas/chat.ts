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
  /** 当前账号能否在本群发言（只读账号 / 跨店账号为 false） */
  canSend: z.boolean(),
});
export type StoreChatGroup = z.infer<typeof storeChatGroupSchema>;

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
