import { describe, expect, it } from "vitest";
import {
  ERROR_CODES,
  GUEST_CHAT_API_PATHS,
  GUEST_CHAT_CONTENT_MAX,
  SOCKET_EVENTS,
} from "../src/constants/index.js";
import {
  guestChatMediaUploadResultSchema,
  guestChatMessageSchema,
  guestChatMessagesPageSchema,
  guestChatMessagesQuerySchema,
  guestChatSendInputSchema,
  guestChatStateSchema,
} from "../src/schemas/guest-chat.js";

const UUID = "0b0d6f1e-9999-4a11-8111-000000000009";
const UUID2 = "0b0d6f1e-9999-4a11-8111-000000000010";

describe("顾客桌台聊天契约", () => {
  it("错误码与 socket 事件常量齐备且不撞号", () => {
    expect(ERROR_CODES.GUEST_CHAT_SESSION_CLOSED).toBe(40909);
    expect(ERROR_CODES.GUEST_CHAT_INVALID_REPLY).toBe(40002);
    expect(ERROR_CODES.GUEST_CHAT_MEDIA_INVALID).toBe(40003);
    const values = Object.values(ERROR_CODES);
    expect(new Set(values).size).toBe(values.length);
    expect(SOCKET_EVENTS.CONSUMER_CHAT_MESSAGE).toBe("consumer:chat:message");
    expect(SOCKET_EVENTS.CONSUMER_CHAT_CLOSED).toBe("consumer:chat:closed");
    expect(SOCKET_EVENTS.STORE_GUEST_CHAT_MESSAGE).toBe("store:guest-chat:message");
    expect(SOCKET_EVENTS.STORE_GUEST_CHAT_CLOSED).toBe("store:guest-chat:closed");
    expect(GUEST_CHAT_API_PATHS.state).toBe("/consumer/chat");
  });

  it("文本消息校验：trim 后 1..500，空白与超长拒绝", () => {
    const base = { kind: "TEXT" as const, clientMsgId: "c:1" };
    expect(guestChatSendInputSchema.safeParse({ ...base, content: "  加一副餐具  " }).success).toBe(
      true,
    );
    expect(guestChatSendInputSchema.safeParse({ ...base, content: "   " }).success).toBe(false);
    expect(guestChatSendInputSchema.safeParse({ ...base }).success).toBe(false);
    expect(
      guestChatSendInputSchema.safeParse({ ...base, content: "字".repeat(GUEST_CHAT_CONTENT_MAX) })
        .success,
    ).toBe(true);
    expect(
      guestChatSendInputSchema.safeParse({
        ...base,
        content: "字".repeat(GUEST_CHAT_CONTENT_MAX + 1),
      }).success,
    ).toBe(false);
    expect(guestChatSendInputSchema.safeParse({ ...base, clientMsgId: "" }).success).toBe(false);
  });

  it("图片消息必须带 mediaId；TEXT 不需要", () => {
    expect(
      guestChatSendInputSchema.safeParse({ kind: "IMAGE", clientMsgId: "c:2" }).success,
    ).toBe(false);
    expect(
      guestChatSendInputSchema.safeParse({ kind: "IMAGE", mediaId: UUID, clientMsgId: "c:2" })
        .success,
    ).toBe(true);
    expect(
      guestChatSendInputSchema.safeParse({ kind: "TEXT", content: "hi", mediaId: "not-uuid", clientMsgId: "c:3" })
        .success,
    ).toBe(false);
  });

  it("消息 DTO：接受员工快照与引用摘要，拒绝缺 clientMsgId 与非白名单 MIME", () => {
    const msg = {
      id: UUID,
      senderType: "STAFF",
      senderName: "王店长",
      senderStoreName: "江汉路店",
      senderRoles: ["STORE_MANAGER"],
      kind: "TEXT",
      content: "好的马上来",
      media: null,
      replyTo: { id: UUID2, kind: "TEXT", content: "加副餐具", mediaId: null },
      clientMsgId: "s:abc",
      createdAt: "2026-12-22T10:00:00.000Z",
    };
    expect(guestChatMessageSchema.safeParse(msg).success).toBe(true);
    expect(guestChatMessageSchema.safeParse({ ...msg, clientMsgId: "" }).success).toBe(false);
    expect(guestChatMessageSchema.safeParse({ ...msg, senderType: "BOSS" }).success).toBe(false);
    expect(
      guestChatMessageSchema.safeParse({
        ...msg,
        kind: "IMAGE",
        media: { id: UUID2, mime: "image/svg+xml", width: 10, height: 10 },
      }).success,
    ).toBe(false);
  });

  it("状态与分页：关闭态允许 canSend=false；limit 默认 30 且上限 50", () => {
    const state = guestChatStateSchema.parse({
      enabled: true,
      storeName: "江汉路店",
      sessionId: UUID,
      tableName: "A02",
      partySize: 4,
      status: "SETTLED",
      canSend: true,
      closedAt: null,
      dayKey: "2026-12-22",
      resetEpoch: 1,
    });
    expect(state.partySize).toBe(4);
    expect(
      guestChatStateSchema.safeParse({ ...state, status: "CLOSED", canSend: false, closedAt: "2026-12-22T11:00:00.000Z" })
        .success,
    ).toBe(true);
    expect(guestChatStateSchema.safeParse({ ...state, partySize: 0 }).success).toBe(false);

    expect(guestChatMessagesQuerySchema.parse({}).limit).toBe(30);
    expect(guestChatMessagesQuerySchema.parse({ limit: "50" }).limit).toBe(50);
    expect(guestChatMessagesQuerySchema.safeParse({ limit: 51 }).success).toBe(false);
    expect(
      guestChatMessagesPageSchema.safeParse({
        messages: [],
        hasMore: false,
        dayKey: "2026-12-22",
        resetEpoch: 1,
      }).success,
    ).toBe(true);
  });

  it("上传结果：mediaId 必填且不允许 svg/gif", () => {
    expect(
      guestChatMediaUploadResultSchema.safeParse({
        mediaId: UUID,
        mime: "image/webp",
        width: 800,
        height: 600,
      }).success,
    ).toBe(true);
    expect(
      guestChatMediaUploadResultSchema.safeParse({ mediaId: UUID, mime: "image/gif", width: null, height: null })
        .success,
    ).toBe(false);
  });
});