import type {
  ListStoreChatMessagesQuery,
  SendStoreChatImageInput,
  SendStoreChatMessageInput,
  StoreChatGroup,
  StoreChatGroups,
  StoreChatMessage,
  StoreChatMessageList,
  StoreChatUnread,
} from "@restaurant/shared";
import { File } from "expo-file-system";
import { http } from "@/src/core/http/client";

/**
 * 门店群接口（对讲机式全员群）。
 * 契约类型全部来自 @restaurant/shared，与后端 /api/v1/chat/* 同源。
 */
export const chatApi = {
  /** 门店群信息：不传 storeId 为当前账号所属门店；传 storeId 为指定门店（总部从群聊列表进入） */
  group: (storeId?: string) =>
    http.get<StoreChatGroup>("/chat/store", storeId ? { params: { storeId } } : undefined),

  /**
   * 群聊列表（总部首页）：数据范围内全部门店群 + 各店未读数 + 最新一条消息 + totalUnread。
   * 门店员工调同一接口只返回本店 1 条（同 DTO，不另开接口）。
   */
  groups: () => http.get<StoreChatGroups>("/chat/groups"),

  /** 最近消息：默认最新 50 条，按时间正序返回；before 传上一页最早一条的 createdAt 向前翻 */
  messages: (query: Pick<ListStoreChatMessagesQuery, "storeId" | "before" | "limit">) =>
    http.get<StoreChatMessageList>("/chat/messages", {
      params: { ...query },
    }),

  /** 发消息：clientMsgId 幂等，弱网重试不会重复落库 */
  send: (input: SendStoreChatMessageInput) => http.post<StoreChatMessage>("/chat/messages", input),

  /** 发图片：客户端已压缩 JPEG 后以 Base64 提交，服务端写本地目录并返回图片消息；超时放宽到 30s */
  sendImage: (input: SendStoreChatImageInput) =>
    http.post<StoreChatMessage>("/chat/images", input, { timeoutMs: 30_000 }),

  /**
   * 发图片（流式二进制）：客户端压缩成 JPEG 文件后直接以 image/jpeg 原始请求体上传，
   * 不再走 Base64 编码；hasOriginal=true 时服务端消息初始 originalStatus=PENDING。
   */
  sendImageBinary: (input: {
    storeId: string;
    clientMsgId: string;
    uri: string;
    width: number;
    height: number;
    hasOriginal: boolean;
  }) =>
    http.uploadFile<StoreChatMessage>(
      `/chat/images/binary?storeId=${encodeURIComponent(input.storeId)}` +
        `&clientMsgId=${encodeURIComponent(input.clientMsgId)}` +
        `&width=${input.width}&height=${input.height}` +
        `&hasOriginal=${input.hasOriginal ? "true" : "false"}`,
      new File(input.uri),
      "image/jpeg",
    ),

  /**
   * 补传原图（消息发送成功后在后台调用）：走原生二进制上传，不经过 Base64。
   * 返回更新后的消息（含 originalUrl）；失败不阻塞消息，长按保存自动回退压缩图。
   */
  uploadImageOriginal: (messageId: string, uri: string, mimeType: string) =>
    http.uploadFile<StoreChatMessage>(
      `/chat/images/${encodeURIComponent(messageId)}/original`,
      new File(uri),
      mimeType,
    ),

  /** 本店群未读数（我上次已读之后别人发的消息数；总部账号无门店群时返回 0） */
  unread: () => http.get<StoreChatUnread>("/chat/unread"),

  /** 标记本店群已读到此刻（服务端时间）：打开群聊 / 停在群聊里收到新消息时调用 */
  markRead: (storeId: string) => http.post<StoreChatUnread>("/chat/read", { storeId }),
};

export const chatKeys = {
  all: ["chat"] as const,
  group: (storeId: string) => [...chatKeys.all, "group", storeId] as const,
  groups: () => [...chatKeys.all, "groups"] as const,
  messages: (storeId: string) => [...chatKeys.all, "messages", storeId] as const,
  unread: () => [...chatKeys.all, "unread"] as const,
};
