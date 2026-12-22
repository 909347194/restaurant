import { describe, expect, it, vi } from "vitest";
import type { GuestChatMessage, GuestChatState } from "@restaurant/shared";
import { ERROR_CODES } from "@restaurant/shared/constants";
import type { ConsumerApi } from "../src/api.js";
import type { StorageAdapter } from "../src/adapters.js";
import { ConsumerApiError } from "../src/errors.js";
import { createGuestChatController, type GuestChatSnapshot } from "../src/guest-chat-session.js";

const SESSION = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION = "22222222-2222-4222-8222-222222222222";
const MEDIA_ID = "33333333-3333-4333-8333-333333333333";
const MSG_1 = "44444444-4444-4444-8444-444444444441";
const MSG_2 = "44444444-4444-4444-8444-444444444442";
const MSG_3 = "44444444-4444-4444-8444-444444444443";

function stateOf(over: Partial<GuestChatState> = {}): GuestChatState {
  return {
    enabled: true,
    storeName: "江汉路店",
    sessionId: SESSION,
    tableName: "A02",
    partySize: 4,
    status: "OPEN",
    canSend: true,
    closedAt: null,
    ...over,
  };
}

function staffMsg(id: string, createdAt: string, over: Partial<GuestChatMessage> = {}): GuestChatMessage {
  return {
    id,
    senderType: "STAFF",
    senderName: "王店长",
    senderRoles: ["STORE_MANAGER"],
    kind: "TEXT",
    content: "马上来",
    media: null,
    replyTo: null,
    clientMsgId: `s:${id.slice(-1)}`,
    createdAt,
    ...over,
  };
}

function memoryStorage(): StorageAdapter {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v);
    },
    removeItem: (k) => {
      data.delete(k);
    },
  };
}

interface ApiHandlers {
  getGuestChat?: (token: string) => Promise<GuestChatState>;
  listGuestChatMessages?: (
    token: string,
    query?: { before?: string; limit?: number },
  ) => Promise<{ messages: GuestChatMessage[]; hasMore: boolean }>;
  sendGuestChatMessage?: (
    token: string,
    input: { kind: "TEXT" | "IMAGE"; content?: string; mediaId?: string; clientMsgId: string },
  ) => Promise<GuestChatMessage>;
  uploadGuestChatMedia?: (token: string, file: unknown) => Promise<{
    mediaId: string;
    mime: "image/jpeg" | "image/png" | "image/webp";
    width: number | null;
    height: number | null;
  }>;
  resolveGuestChatMedia?: (token: string, mediaId: string) => Promise<string>;
}

function makeApi(handlers: ApiHandlers = {}) {
  const api = {
    supportsGuestChatMedia: true,
    getGuestChat: vi.fn(handlers.getGuestChat ?? (async () => stateOf())),
    listGuestChatMessages: vi.fn(
      handlers.listGuestChatMessages ?? (async () => ({ messages: [], hasMore: false })),
    ),
    sendGuestChatMessage: vi.fn(
      handlers.sendGuestChatMessage ??
        (async (_token: string, input: { kind: "TEXT" | "IMAGE"; content?: string; mediaId?: string; clientMsgId: string }) => ({
          id: MSG_3,
          senderType: "GUEST" as const,
          senderName: null,
          senderRoles: [],
          kind: input.kind,
          content: input.content ?? null,
          media: input.mediaId ? { id: input.mediaId, mime: "image/png" as const, width: 10, height: 10 } : null,
          replyTo: null,
          clientMsgId: input.clientMsgId,
          createdAt: "2026-12-22T10:00:05.000Z",
        })),
    ),
    uploadGuestChatMedia: vi.fn(
      handlers.uploadGuestChatMedia ??
        (async () => ({ mediaId: MEDIA_ID, mime: "image/png" as const, width: 800, height: 600 })),
    ),
    resolveGuestChatMedia: vi.fn(
      handlers.resolveGuestChatMedia ?? (async (_token: string, mediaId: string) => `blob:${mediaId}`),
    ),
  };
  return api as unknown as ConsumerApi & typeof api;
}

function makeController(api: ReturnType<typeof makeApi>, over?: { token?: string | null }) {
  let token: string | null = over && "token" in over ? (over.token ?? null) : "guest-token";
  const storage = memoryStorage();
  const released: string[] = [];
  const controller = createGuestChatController({
    api,
    storage,
    getToken: () => token,
    sessionId: SESSION,
    now: () => "2026-12-22T10:10:00.000Z",
    releaseMedia: (src) => released.push(src),
  });
  const snaps: GuestChatSnapshot[] = [];
  controller.subscribe(() => snaps.push(controller.getSnapshot()));
  return {
    controller,
    snaps,
    storage,
    released,
    setToken: (next: string | null) => {
      token = next;
    },
  };
}

describe("顾客聊天会话控制器", () => {
  it("start：活跃会话拉最新一页并进入 ready；message 从早到晚排序", async () => {
    const api = makeApi({
      listGuestChatMessages: async () => ({
        messages: [
          staffMsg(MSG_2, "2026-12-22T10:00:02.000Z"),
          staffMsg(MSG_1, "2026-12-22T10:00:01.000Z"),
        ],
        hasMore: true,
      }),
    });
    const { controller } = makeController(api);
    await controller.start();
    const snap = controller.getSnapshot();
    expect(snap.phase).toBe("ready");
    expect(snap.enabled).toBe(true);
    expect(snap.closed).toBe(false);
    expect(snap.hasMore).toBe(true);
    expect(snap.bubbles.map((b) => b.id)).toEqual([MSG_1, MSG_2]);
    expect(snap.bubbles.every((b) => b.delivery === "SENT")).toBe(true);
    // lastSeenAt 为 null 时：历史员工消息全算未读，首扫即能看到角标
    expect(snap.unreadCount).toBe(2);
    expect(api.listGuestChatMessages).toHaveBeenCalledWith("guest-token", { limit: 30 });
  });

  it("start：enabled=false 不拉消息；404/403 优雅降级为只保留呼叫；不进入错误页", async () => {
    const api = makeApi({ getGuestChat: async () => stateOf({ enabled: false }) });
    const a = makeController(api);
    await a.controller.start();
    expect(a.controller.getSnapshot().phase).toBe("ready");
    expect(a.controller.getSnapshot().enabled).toBe(false);
    expect(api.listGuestChatMessages).not.toHaveBeenCalled();

    const api404 = makeApi({
      getGuestChat: async () => {
        throw new ConsumerApiError("not found", ERROR_CODES.NOT_FOUND, 404);
      },
    });
    const b = makeController(api404);
    await b.controller.start();
    expect(b.controller.getSnapshot().phase).toBe("ready");
    expect(b.controller.getSnapshot().enabled).toBe(false);
    expect(b.controller.getSnapshot().error).toBeNull();
  });

  it("start：40909 视为已结束而非错误；网络错误进入 error 且可重试", async () => {
    const closedApi = makeApi({
      getGuestChat: async () => {
        throw new ConsumerApiError("已结束", ERROR_CODES.GUEST_CHAT_SESSION_CLOSED, 409);
      },
    });
    const a = makeController(closedApi);
    await a.controller.start();
    expect(a.controller.getSnapshot().closed).toBe(true);
    expect(a.controller.getSnapshot().phase).toBe("ready");

    let fail = true;
    const flakyApi = makeApi({
      getGuestChat: async () => {
        if (fail) throw new ConsumerApiError("服务开小差", ERROR_CODES.INTERNAL_ERROR, 500);
        return stateOf();
      },
    });
    const b = makeController(flakyApi);
    await b.controller.start();
    expect(b.controller.getSnapshot().phase).toBe("error");
    expect(b.controller.getSnapshot().error).toBe("服务开小差");
    fail = false;
    await b.controller.start();
    expect(b.controller.getSnapshot().phase).toBe("ready");
    expect(b.controller.getSnapshot().error).toBeNull();
  });

  it("无令牌：start 直接 ready + enabled=false；sendText 返回 NO_TOKEN", async () => {
    const api = makeApi();
    const { controller } = makeController(api, { token: null });
    await controller.start();
    expect(controller.getSnapshot().phase).toBe("ready");
    expect(controller.getSnapshot().enabled).toBe(false);
    await expect(controller.sendText("你好")).resolves.toBe("NO_TOKEN");
  });

  it("sendText：乐观 SENDING → 服务端替换 SENT，clientMsgId 与 trim 后文本随请求发出", async () => {
    const api = makeApi();
    const { controller, snaps } = makeController(api);
    await controller.start();
    const outcome = await controller.sendText("  加一副餐具  ");
    expect(outcome).toBe("SENT");
    const snap = controller.getSnapshot();
    expect(snap.bubbles).toHaveLength(1);
    expect(snap.bubbles[0]!.id).toBe(MSG_3);
    expect(snap.bubbles[0]!.delivery).toBe("SENT");
    expect(snap.bubbles[0]!.content).toBe("加一副餐具");
    // 乐观气泡曾以 SENDING 出现过
    expect(snaps.some((s) => s.bubbles.some((b) => b.delivery === "SENDING"))).toBe(true);
    const [, input] = api.sendGuestChatMessage.mock.calls[0]!;
    expect(input.kind).toBe("TEXT");
    expect(input.content).toBe("加一副餐具");
    expect(input.clientMsgId.startsWith("c:")).toBe(true);
    expect(snap.bubbles[0]!.clientMsgId).toBe(input.clientMsgId);
  });

  it("sendText：空白/超长返回 INVALID 且不发请求", async () => {
    const api = makeApi();
    const { controller } = makeController(api);
    await controller.start();
    await expect(controller.sendText("   ")).resolves.toBe("INVALID");
    await expect(controller.sendText("字".repeat(501))).resolves.toBe("INVALID");
    expect(api.sendGuestChatMessage).not.toHaveBeenCalled();
  });

  it("发送失败 → FAILED → 重试复用同一个 clientMsgId 并成功替换", async () => {
    let failOnce = true;
    const api = makeApi({
      sendGuestChatMessage: async (_t, input) => {
        if (failOnce) {
          failOnce = false;
          throw new ConsumerApiError("网络异常", 50000, 500);
        }
        return {
          id: MSG_3,
          senderType: "GUEST",
          senderName: null,
          senderRoles: [],
          kind: "TEXT",
          content: input.content ?? null,
          media: null,
          replyTo: null,
          clientMsgId: input.clientMsgId,
          createdAt: "2026-12-22T10:00:05.000Z",
        };
      },
    });
    const { controller } = makeController(api);
    await controller.start();
    await expect(controller.sendText("需要打包袋")).resolves.toBe("FAILED");
    const failed = controller.getSnapshot().bubbles;
    expect(failed).toHaveLength(1);
    expect(failed[0]!.delivery).toBe("FAILED");
    const firstKey = failed[0]!.clientMsgId;

    await expect(controller.retry(firstKey)).resolves.toBe("SENT");
    const calls = api.sendGuestChatMessage.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]![1].clientMsgId).toBe(firstKey);
    expect(calls[1]![1].clientMsgId).toBe(firstKey);
    const done = controller.getSnapshot().bubbles;
    expect(done).toHaveLength(1);
    expect(done[0]!.id).toBe(MSG_3);
    expect(done[0]!.delivery).toBe("SENT");
  });

  it("发送时遇 40909：切关闭态、气泡 FAILED，之后重试/再发都被拦下", async () => {
    const api = makeApi({
      sendGuestChatMessage: async () => {
        throw new ConsumerApiError("已结束", ERROR_CODES.GUEST_CHAT_SESSION_CLOSED, 409);
      },
    });
    const { controller } = makeController(api);
    await controller.start();
    await expect(controller.sendText("还有人吗")).resolves.toBe("CLOSED");
    const snap = controller.getSnapshot();
    expect(snap.closed).toBe(true);
    expect(snap.bubbles[0]!.delivery).toBe("FAILED");
    const key = snap.bubbles[0]!.clientMsgId;
    await expect(controller.retry(key)).resolves.toBe("CLOSED");
    await expect(controller.sendText("再发一条")).resolves.toBe("CLOSED");
    expect(api.sendGuestChatMessage).toHaveBeenCalledTimes(1);
  });

  it("sendImage：上传成功 → 用 mediaId 发消息 → 服务端消息替换乐观项并保留本地预览", async () => {
    const api = makeApi();
    const { controller, snaps } = makeController(api);
    await controller.start();
    await expect(controller.sendImage({ fake: "file" }, { localPreview: "blob:local" })).resolves.toBe(
      "SENT",
    );
    expect(api.uploadGuestChatMedia).toHaveBeenCalledTimes(1);
    expect(api.sendGuestChatMessage).toHaveBeenCalledTimes(1);
    const [, input] = api.sendGuestChatMessage.mock.calls[0]!;
    expect(input.kind).toBe("IMAGE");
    expect(input.mediaId).toBe(MEDIA_ID);
    const snap = controller.getSnapshot();
    expect(snap.bubbles).toHaveLength(1);
    expect(snap.bubbles[0]!.media?.id).toBe(MEDIA_ID);
    expect(snap.bubbles[0]!.localPreview).toBe("blob:local");
    // 上传阶段：乐观图片消息 uploading=true 且没有 media
    expect(snaps.some((s) => s.bubbles.some((b) => b.uploading === true && b.media === null))).toBe(
      true,
    );
  });

  it("sendImage：上传失败 → FAILED 且不发消息；重试重新上传后成功", async () => {
    let uploadFail = true;
    const api = makeApi({
      uploadGuestChatMedia: async () => {
        if (uploadFail) {
          uploadFail = false;
          throw new ConsumerApiError("图片太大", ERROR_CODES.GUEST_CHAT_MEDIA_INVALID, 400);
        }
        return { mediaId: MEDIA_ID, mime: "image/png", width: 800, height: 600 };
      },
    });
    const { controller } = makeController(api);
    await controller.start();
    await expect(controller.sendImage({ fake: "file" })).resolves.toBe("FAILED");
    expect(api.sendGuestChatMessage).not.toHaveBeenCalled();
    let snap = controller.getSnapshot();
    expect(snap.bubbles[0]!.delivery).toBe("FAILED");
    expect(snap.bubbles[0]!.uploading).toBe(false);

    // 重试时 upload 成功：之后再次重试不应重复上传
    await expect(controller.retry(snap.bubbles[0]!.clientMsgId)).resolves.toBe("SENT");
    expect(api.uploadGuestChatMedia).toHaveBeenCalledTimes(2);
    expect(api.sendGuestChatMessage).toHaveBeenCalledTimes(1);
    snap = controller.getSnapshot();
    expect(snap.bubbles[0]!.delivery).toBe("SENT");
  });

  it("sendImage：壳层不支持图片（supportsGuestChatMedia=false）返回 DISABLED", async () => {
    const api = makeApi();
    (api as { supportsGuestChatMedia: boolean }).supportsGuestChatMedia = false;
    const { controller } = makeController(api);
    await controller.start();
    await expect(controller.sendImage({ fake: "file" })).resolves.toBe("DISABLED");
  });

  it("loadOlder：before 取最早一条服务端消息 createdAt，前插去重并更新 hasMore", async () => {
    const api = makeApi({
      listGuestChatMessages: async (_t, query) => {
        if (!query?.before) {
          return { messages: [staffMsg(MSG_2, "2026-12-22T10:00:02.000Z")], hasMore: true };
        }
        return { messages: [staffMsg(MSG_1, "2026-12-22T10:00:01.000Z")], hasMore: false };
      },
    });
    const { controller } = makeController(api);
    await controller.start();
    await controller.loadOlder();
    expect(api.listGuestChatMessages).toHaveBeenLastCalledWith("guest-token", {
      before: "2026-12-22T10:00:02.000Z",
      limit: 30,
    });
    const snap = controller.getSnapshot();
    expect(snap.bubbles.map((b) => b.id)).toEqual([MSG_1, MSG_2]);
    expect(snap.hasMore).toBe(false);
    expect(snap.loadingOlder).toBe(false);
  });

  it("markSeen：lastSeenAt 推进到最新员工消息时间并持久化，未读归零；不回退", async () => {
    const api = makeApi({
      listGuestChatMessages: async () => ({
        messages: [
          staffMsg(MSG_1, "2026-12-22T10:00:01.000Z"),
          staffMsg(MSG_2, "2026-12-22T10:00:02.000Z"),
        ],
        hasMore: false,
      }),
    });
    const { controller, storage } = makeController(api);
    await controller.start();
    expect(controller.getSnapshot().unreadCount).toBe(2);
    controller.markSeen();
    expect(controller.getSnapshot().unreadCount).toBe(0);
    expect(controller.getSnapshot().lastSeenAt).toBe("2026-12-22T10:00:02.000Z");
    expect(storage.getItem(`consumer_chat_last_seen:${SESSION}`)).toBe("2026-12-22T10:00:02.000Z");

    // 新员工消息到达 → 未读 +1；再 markSeen → 归零
    controller.onSocketMessage({
      storeId: "store",
      sessionId: SESSION,
      message: staffMsg(MSG_3, "2026-12-22T10:00:09.000Z"),
    });
    expect(controller.getSnapshot().unreadCount).toBe(1);
    controller.markSeen();
    expect(controller.getSnapshot().unreadCount).toBe(0);
    expect(controller.getSnapshot().lastSeenAt).toBe("2026-12-22T10:00:09.000Z");
  });

  it("onSocketMessage：忽略其他桌；关闭后不再追加；同一条广播到达两次不重复", async () => {
    const api = makeApi();
    const { controller } = makeController(api);
    await controller.start();
    controller.onSocketMessage({
      storeId: "store",
      sessionId: OTHER_SESSION,
      message: staffMsg(MSG_1, "2026-12-22T10:00:01.000Z"),
    });
    expect(controller.getSnapshot().bubbles).toHaveLength(0);

    const payload = {
      storeId: "store",
      sessionId: SESSION,
      message: staffMsg(MSG_1, "2026-12-22T10:00:01.000Z"),
    };
    controller.onSocketMessage(payload);
    controller.onSocketMessage(payload);
    expect(controller.getSnapshot().bubbles).toHaveLength(1);

    controller.onSocketClosed({
      storeId: "store",
      sessionId: SESSION,
      status: "CLOSED",
      closedAt: "2026-12-22T10:05:00.000Z",
    });
    controller.onSocketMessage({
      storeId: "store",
      sessionId: SESSION,
      message: staffMsg(MSG_2, "2026-12-22T10:06:00.000Z"),
    });
    expect(controller.getSnapshot().closed).toBe(true);
    expect(controller.getSnapshot().bubbles).toHaveLength(1);
  });

  it("onSocketClosed：在途 SENDING 气泡标 FAILED；重连 refreshState 遇到已关闭则进入关闭态", async () => {
    let state = stateOf();
    let release: (() => void) | null = null;
    const api = makeApi({
      getGuestChat: async () => state,
      listGuestChatMessages: async () => ({ messages: [], hasMore: false }),
      sendGuestChatMessage: () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              id: MSG_3,
              senderType: "GUEST",
              senderName: null,
              senderRoles: [],
              kind: "TEXT",
              content: "在吗",
              media: null,
              replyTo: null,
              clientMsgId: "c:x",
              createdAt: "2026-12-22T10:00:05.000Z",
            });
        }),
    });
    const { controller } = makeController(api);
    await controller.start();
    const sending = controller.sendText("在吗");
    expect(controller.getSnapshot().bubbles[0]!.delivery).toBe("SENDING");
    controller.onSocketClosed({
      storeId: "store",
      sessionId: SESSION,
      status: "ABANDONED",
      closedAt: "2026-12-22T10:05:00.000Z",
    });
    expect(controller.getSnapshot().bubbles[0]!.delivery).toBe("FAILED");
    expect(controller.getSnapshot().closed).toBe(true);
    release?.();
    await expect(sending).resolves.toBe("SENT");

    // refreshState：后端说已关闭 → 切关闭态
    state = stateOf({ status: "CLOSED", canSend: false, closedAt: "2026-12-22T10:05:00.000Z" });
    await controller.refreshState();
    expect(controller.getSnapshot().closed).toBe(true);
    expect(controller.getSnapshot().state?.status).toBe("CLOSED");
  });

  it("refreshState：仍活跃时合并最新一页（按 id 去重不丢已有历史）", async () => {
    let page = { messages: [staffMsg(MSG_1, "2026-12-22T10:00:01.000Z")], hasMore: false };
    const api = makeApi({ listGuestChatMessages: async () => page });
    const { controller } = makeController(api);
    await controller.start();
    page = {
      messages: [
        staffMsg(MSG_1, "2026-12-22T10:00:01.000Z"),
        staffMsg(MSG_2, "2026-12-22T10:00:02.000Z"),
      ],
      hasMore: false,
    };
    await controller.refreshState();
    expect(controller.getSnapshot().bubbles.map((b) => b.id)).toEqual([MSG_1, MSG_2]);
  });

  it("resolveMedia：带令牌走缓存；dispose 释放资源", async () => {
    const api = makeApi();
    const { controller, released } = makeController(api);
    await controller.start();
    await expect(controller.resolveMedia(MEDIA_ID)).resolves.toBe(`blob:${MEDIA_ID}`);
    await expect(controller.resolveMedia(MEDIA_ID)).resolves.toBe(`blob:${MEDIA_ID}`);
    expect(api.resolveGuestChatMedia).toHaveBeenCalledTimes(1);
    expect(api.resolveGuestChatMedia).toHaveBeenCalledWith("guest-token", MEDIA_ID);
    expect(controller.peekMedia(MEDIA_ID)).toBe(`blob:${MEDIA_ID}`);
    controller.dispose();
    expect(released).toEqual([`blob:${MEDIA_ID}`]);
  });
});