import type {
  ListStoreChatMessagesQuery,
  SendStoreChatMessageInput,
  StoreChatGroup,
  StoreChatMessage,
  StoreChatMessageList,
  StoreChatUnread,
} from "@restaurant/shared";
import { http } from "@/src/core/http/client";

/**
 * 门店群接口（对讲机式全员群）。
 * 契约类型全部来自 @restaurant/shared，与后端 /api/v1/chat/* 同源。
 */
export const chatApi = {
  /** 当前登录者所在门店的全员群信息（群名/在职人数/是否可发言） */
  group: () => http.get<StoreChatGroup>("/chat/store"),

  /** 最近消息：默认最新 50 条，按时间正序返回；before 传上一页最早一条的 createdAt 向前翻 */
  messages: (query: Pick<ListStoreChatMessagesQuery, "storeId" | "before" | "limit">) =>
    http.get<StoreChatMessageList>("/chat/messages", {
      params: { ...query },
    }),

  /** 发消息：clientMsgId 幂等，弱网重试不会重复落库 */
  send: (input: SendStoreChatMessageInput) => http.post<StoreChatMessage>("/chat/messages", input),

  /** 本店群未读数（我上次已读之后别人发的消息数；总部账号无门店群时返回 0） */
  unread: () => http.get<StoreChatUnread>("/chat/unread"),

  /** 标记本店群已读到此刻（服务端时间）：打开群聊 / 停在群聊里收到新消息时调用 */
  markRead: (storeId: string) => http.post<StoreChatUnread>("/chat/read", { storeId }),
};

export const chatKeys = {
  all: ["chat"] as const,
  group: () => [...chatKeys.all, "group"] as const,
  messages: (storeId: string) => [...chatKeys.all, "messages", storeId] as const,
  unread: () => [...chatKeys.all, "unread"] as const,
};
