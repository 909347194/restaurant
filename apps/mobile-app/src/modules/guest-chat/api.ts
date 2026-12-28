import { http } from "@/src/core/http/client";
import { STORE_INQUIRY_STAFF_API_PATHS } from "@restaurant/shared";
import type {
  GuestChatMessagesPage,
  GuestChatOverview,
  GuestChatReadResult,
  GuestChatUploadResult,
  SendGuestChatMessageInput,
  GuestChatMessage,
} from "./types";

export interface GuestChatImageUploadFile {
  uri: string;
  name: string;
  type: string;
}

export const guestChatApi = {
  /** 本店活跃顾客线程列表（待回复优先 + 最近消息倒序） */
  overview: () => http.get<GuestChatOverview>("/chat/guest/overview"),

  /** 单桌历史（按时间正序；beforeSeq 传上一页最早一条消息的 seq 游标） */
  messages: (query: { sessionId: string; beforeSeq?: number; limit?: number }) =>
    http.get<GuestChatMessagesPage>("/chat/guest/messages", { params: { ...query } }),

  /** 回复本桌顾客：sessionId 必填，clientMsgId 幂等 */
  send: (input: SendGuestChatMessageInput) =>
    http.post<GuestChatMessage>("/chat/guest/messages", input, { timeoutMs: 30_000 }),

  /** 进入单桌对话页时标记该桌已读（服务端时间，只前进不倒退） */
  markRead: (sessionId: string) =>
    http.post<GuestChatReadResult>("/chat/guest/read", { sessionId }),

  /**
   * 员工发图：multipart 上传到目标会话，返回 mediaId。
   * 契约字段：sessionId + file（JPEG/PNG/WebP）；响应兼容 url / thumbnailUrl 可选。
   */
  uploadMedia: (sessionId: string, file: GuestChatImageUploadFile) => {
    const form = new FormData();
    form.append("sessionId", sessionId);
    // React Native 的 FormData 附件对象不是 DOM Blob，TS 侧显式断言
    form.append("file", { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
    return http.uploadMultipart<GuestChatUploadResult>("/chat/guest/media", form);
  },

  /** 门店咨询（扫码前售前咨询）消息：与在店桌聊分开的独立接口，按当前员工门店隔离 */
  inquiryMessages: (query: { threadId: string; beforeSeq?: number; limit?: number }) =>
    http.get<GuestChatMessagesPage>(STORE_INQUIRY_STAFF_API_PATHS.messages, {
      params: { ...query },
    }),

  inquirySend: (input: SendGuestChatMessageInput & { threadId: string }) => {
    const { sessionId: _sessionId, ...body } = input;
    return http.post<GuestChatMessage>(STORE_INQUIRY_STAFF_API_PATHS.messages, body, {
      timeoutMs: 30_000,
    });
  },

  inquiryMarkRead: (threadId: string) =>
    http.post<GuestChatReadResult>(STORE_INQUIRY_STAFF_API_PATHS.read, { threadId }),

  inquiryUploadMedia: (threadId: string, file: GuestChatImageUploadFile) => {
    const form = new FormData();
    // 后端 multipart 解析沿用 sessionId 字段承载线程 ID
    form.append("sessionId", threadId);
    form.append("file", { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
    return http.uploadMultipart<GuestChatUploadResult>(
      STORE_INQUIRY_STAFF_API_PATHS.media,
      form,
    );
  },
};

export const guestChatKeys = {
  all: ["guest-chat"] as const,
  overviewRoot: () => [...guestChatKeys.all, "overview"] as const,
  overview: (storeId: string) => [...guestChatKeys.all, "overview", storeId] as const,
  messagesRoot: () => [...guestChatKeys.all, "messages"] as const,
  messages: (sessionId: string) => [...guestChatKeys.all, "messages", sessionId] as const,
};
