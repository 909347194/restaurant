import { describe, expect, it, vi } from "vitest";
import type { GuestChatMessage } from "@restaurant/shared";
import { GUEST_CHAT_CONTENT_MAX } from "@restaurant/shared/constants";
import {
  buildOptimisticGuestBubble,
  chatDraftKey,
  chatLastSeenKey,
  classifyGuestChatFailure,
  countUnreadStaffReplies,
  createGuestChatMediaCache,
  createGuestClientMsgId,
  guestChatDeliveryHint,
  guestChatPreview,
  isAutoRetryGuestChatFailure,
  isGuestChatActive,
  isRetryableGuestChatFailure,
  isGuestChatClosed,
  latestStaffReply,
  markGuestBubble,
  mergeGuestChatBubbles,
  normalizeGuestChatText,
  readChatLastSeen,
  readGuestChatDraft,
  updateGuestBubble,
  writeGuestChatDraft,
  writeChatLastSeen,
  type GuestChatBubble,
} from "../src/guest-chat.js";
import type { StorageAdapter } from "../src/adapters.js";
import { ConsumerApiError } from "../src/errors.js";

const UUID_A = "0b0d6f1e-9999-4a11-8111-000000000001";
const UUID_B = "0b0d6f1e-9999-4a11-8111-000000000002";

function msg(over: Partial<GuestChatMessage> = {}): GuestChatMessage {
  return {
    id: UUID_A,
    senderType: "STAFF",
    senderName: "王店长",
    senderRoles: ["STORE_MANAGER"],
    kind: "TEXT",
    content: "马上来",
    media: null,
    replyTo: null,
    clientMsgId: "s:1",
    createdAt: "2026-12-22T10:00:00.000Z",
    ...over,
  };
}

function memoryStorage(): StorageAdapter & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe("顾客聊天纯函数", () => {
  it("clientMsgId：前缀 c: / s:、长度 ≤ 64、两次不相等", () => {
    const a = createGuestClientMsgId("GUEST");
    const b = createGuestClientMsgId("GUEST");
    expect(a.startsWith("c:")).toBe(true);
    expect(createGuestClientMsgId("STAFF").startsWith("s:")).toBe(true);
    expect(a).not.toBe(b);
    expect(a.length).toBeLessThanOrEqual(64);
    expect(createGuestClientMsgId()).toMatch(/^c:/);
  });

  it("文本校验：trim 后 1..500，空白与超长返回 null", () => {
    expect(normalizeGuestChatText("  加一副餐具 ")).toBe("加一副餐具");
    expect(normalizeGuestChatText("   ")).toBeNull();
    expect(normalizeGuestChatText("字".repeat(GUEST_CHAT_CONTENT_MAX))).toHaveLength(500);
    expect(normalizeGuestChatText("字".repeat(GUEST_CHAT_CONTENT_MAX + 1))).toBeNull();
  });

  it("活跃判定：OPEN / SETTLED 活跃，CLOSED / ABANDONED 关闭", () => {
    expect(isGuestChatActive("OPEN")).toBe(true);
    expect(isGuestChatActive("SETTLED")).toBe(true);
    expect(isGuestChatActive("CLOSED")).toBe(false);
    expect(isGuestChatActive("ABANDONED")).toBe(false);
    expect(
      isGuestChatClosed({ status: "SETTLED", canSend: true }),
    ).toBe(false);
    expect(isGuestChatClosed({ status: "SETTLED", canSend: false })).toBe(true);
    expect(isGuestChatClosed({ status: "CLOSED", canSend: false })).toBe(true);
    expect(isGuestChatClosed(null)).toBe(false);
  });

  it("合并：同 id 去重（重复广播不增气泡）", () => {
    const m = msg();
    const once = mergeGuestChatBubbles([], [m]);
    const twice = mergeGuestChatBubbles(once, [m]);
    expect(twice).toHaveLength(1);
    expect(twice[0]!.delivery).toBe("SENT");
  });

  it("合并：服务端消息按 clientMsgId 替换乐观气泡，并保留本地预览", () => {
    const optimistic = buildOptimisticGuestBubble({
      kind: "IMAGE",
      clientMsgId: "c:img1",
      createdAt: "2026-12-22T09:59:59.000Z",
      localPreview: "blob:local-preview",
      uploading: false,
    });
    expect(optimistic.id.startsWith("pending:")).toBe(true);
    const withPending = mergeGuestChatBubbles([], [optimistic]);
    expect(withPending).toHaveLength(1);

    const server = msg({
      id: UUID_B,
      senderType: "GUEST",
      senderName: null,
      senderRoles: [],
      kind: "IMAGE",
      content: null,
      media: { id: UUID_A, mime: "image/jpeg", width: 800, height: 600 },
      clientMsgId: "c:img1",
      createdAt: "2026-12-22T10:00:01.000Z",
    });
    const merged = mergeGuestChatBubbles(withPending, [server]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.id).toBe(UUID_B);
    expect(merged[0]!.delivery).toBe("SENT");
    expect(merged[0]!.localPreview).toBe("blob:local-preview");
  });

  it("合并：已有服务端同 clientMsgId 时不再追加乐观项（过期重试不冒双气泡）", () => {
    const server = msg({ id: UUID_A, clientMsgId: "c:dup" });
    const stale = buildOptimisticGuestBubble({
      kind: "TEXT",
      content: "hello",
      clientMsgId: "c:dup",
      createdAt: "2026-12-22T09:00:00.000Z",
    });
    const merged = mergeGuestChatBubbles(mergeGuestChatBubbles([], [server]), [stale]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.id).toBe(UUID_A);
  });

  it("合并：乱序到达按 (createdAt, id) 稳定升序", () => {
    const a = msg({ id: "aaaaaaaa-0000-4000-8000-000000000000", createdAt: "2026-12-22T10:00:01.000Z", clientMsgId: "s:a" });
    const b = msg({ id: "bbbbbbbb-0000-4000-8000-000000000000", createdAt: "2026-12-22T10:00:01.000Z", clientMsgId: "s:b" });
    const c = msg({ id: "cccccccc-0000-4000-8000-000000000000", createdAt: "2026-12-22T10:00:00.000Z", clientMsgId: "s:c" });
    const merged = mergeGuestChatBubbles([], [b, a, c]);
    expect(merged.map((x) => x.id)).toEqual([c.id, a.id, b.id]);
  });

  it("投递状态：FAILED → SENDING → SENT 之后不再被改；updateGuestBubble 回填 media", () => {
    const optimistic = buildOptimisticGuestBubble({
      kind: "IMAGE",
      clientMsgId: "c:up",
      createdAt: "2026-12-22T10:00:00.000Z",
      uploading: true,
    });
    let list: GuestChatBubble[] = [optimistic];
    list = markGuestBubble(list, "c:up", "FAILED");
    expect(list[0]!.delivery).toBe("FAILED");
    expect(list[0]!.uploading).toBe(false);
    list = updateGuestBubble(list, "c:up", {
      delivery: "SENDING",
      media: { id: UUID_A, mime: "image/png", width: 10, height: 10 },
    });
    expect(list[0]!.delivery).toBe("SENDING");
    expect(list[0]!.media?.id).toBe(UUID_A);
    list = mergeGuestChatBubbles(list, [msg({ id: UUID_B, clientMsgId: "c:up", senderType: "GUEST" })]);
    expect(list[0]!.delivery).toBe("SENT");
    const after = markGuestBubble(list, "c:up", "FAILED");
    expect(after[0]!.delivery).toBe("SENT");
  });

  it("未读：只计晚于 lastSeenAt 的员工已落库消息；顾客/系统/未落库不计", () => {
    const bubbles: GuestChatBubble[] = [
      { ...msg({ id: "00000000-0000-4000-8000-000000000001", createdAt: "2026-12-22T09:00:00.000Z", clientMsgId: "s:1" }), delivery: "SENT" },
      { ...msg({ id: "00000000-0000-4000-8000-000000000002", createdAt: "2026-12-22T10:00:00.000Z", clientMsgId: "s:2" }), delivery: "SENT" },
      { ...msg({ id: "00000000-0000-4000-8000-000000000003", senderType: "GUEST", createdAt: "2026-12-22T10:01:00.000Z", clientMsgId: "c:1" }), delivery: "SENT" },
      { ...msg({ id: "00000000-0000-4000-8000-000000000004", senderType: "SYSTEM", createdAt: "2026-12-22T10:02:00.000Z", clientMsgId: "sys:1" }), delivery: "SENT" },
      { ...msg({ id: "pending:c:x", createdAt: "2026-12-22T10:03:00.000Z", clientMsgId: "c:x" }), delivery: "SENDING" },
    ];
    expect(countUnreadStaffReplies(bubbles, null)).toBe(2);
    expect(countUnreadStaffReplies(bubbles, "2026-12-22T09:30:00.000Z")).toBe(1);
    expect(countUnreadStaffReplies(bubbles, "2026-12-22T10:00:00.000Z")).toBe(0);
    expect(latestStaffReply(bubbles)?.id).toBe("00000000-0000-4000-8000-000000000002");
  });

  it("预览：图片显示 [图片]，文本压成一行并截断 40 字", () => {
    expect(guestChatPreview({ kind: "IMAGE", content: null })).toBe("[图片]");
    expect(guestChatPreview({ kind: "TEXT", content: " 你好\n  在吗 " })).toBe("你好 在吗");
    const long = guestChatPreview({ kind: "TEXT", content: "字".repeat(80) });
    expect(long).toHaveLength(41);
    expect(long.endsWith("…")).toBe(true);
  });

  it("lastSeenAt：按 sessionId 存键、只前进、忽略非法值", () => {
    const storage = memoryStorage();
    expect(readChatLastSeen(storage, UUID_A)).toBeNull();
    expect(writeChatLastSeen(storage, UUID_A, "2026-12-22T10:00:00.000Z")).toBe("2026-12-22T10:00:00.000Z");
    expect(storage.data.get(chatLastSeenKey(UUID_A))).toBe("2026-12-22T10:00:00.000Z");
    // 更早的时间不回写
    expect(writeChatLastSeen(storage, UUID_A, "2026-12-22T09:00:00.000Z")).toBe("2026-12-22T10:00:00.000Z");
    expect(readChatLastSeen(storage, UUID_A)).toBe("2026-12-22T10:00:00.000Z");
    // 推进
    expect(writeChatLastSeen(storage, UUID_A, "2026-12-22T11:00:00.000Z")).toBe("2026-12-22T11:00:00.000Z");
    // 另一桌互不影响
    expect(readChatLastSeen(storage, UUID_B)).toBeNull();
    // 非法值忽略
    expect(writeChatLastSeen(storage, UUID_A, "not-a-date")).toBe("2026-12-22T11:00:00.000Z");
  });

  it("媒体缓存：同 id 并发只调一次 resolve；淘汰时 release；失败不入缓存", async () => {
    const calls: string[] = [];
    const released: string[] = [];
    const resolver = vi.fn(async (_token: string, mediaId: string) => {
      calls.push(mediaId);
      if (mediaId === "bad") throw new Error("boom");
      return `blob:${mediaId}`;
    });
    const cache = createGuestChatMediaCache(
      { resolve: resolver, release: (src) => released.push(src) },
      { max: 2 },
    );

    const [a, b] = await Promise.all([
      cache.get("t", "m1"),
      cache.get("t", "m1"),
    ]);
    expect(a).toBe("blob:m1");
    expect(b).toBe("blob:m1");
    expect(calls).toEqual(["m1"]);
    expect(cache.peek("m1")).toBe("blob:m1");

    await expect(cache.get("t", "bad")).rejects.toThrow("boom");
    await cache.get("t", "m2");
    await cache.get("t", "m3");
    expect(cache.size()).toBe(2);
    expect(released).toEqual(["blob:m1"]);

    cache.clear();
    expect(cache.size()).toBe(0);
    expect(released.sort()).toEqual(["blob:m1", "blob:m2", "blob:m3"]);
  });

  it("失败分类与重试策略：网络/服务端可自动重试；限流/媒体/内容非法不自动重试", () => {
    expect(classifyGuestChatFailure(new Error("x"))).toBe("UNKNOWN");
    expect(classifyGuestChatFailure(new ConsumerApiError("断网", 50000, 0))).toBe("NETWORK");
    expect(classifyGuestChatFailure(new ConsumerApiError("频繁", 42901, 429))).toBe("RATE_LIMITED");
    expect(classifyGuestChatFailure(new ConsumerApiError("媒体", 40003, 400))).toBe("MEDIA");
    expect(classifyGuestChatFailure(new ConsumerApiError("内容", 40002, 400))).toBe("INVALID");
    expect(classifyGuestChatFailure(new ConsumerApiError("繁忙", 50000, 503))).toBe("SERVER");
    expect(classifyGuestChatFailure(new ConsumerApiError("结束", 40909, 409))).toBe("CLOSED");
    expect(classifyGuestChatFailure(new ConsumerApiError("门店暂关", 40910, 409))).toBe("DISABLED");
    expect(isAutoRetryGuestChatFailure("NETWORK")).toBe(true);
    expect(isAutoRetryGuestChatFailure("SERVER")).toBe(true);
    expect(isAutoRetryGuestChatFailure("RATE_LIMITED")).toBe(false);
    expect(isRetryableGuestChatFailure("RATE_LIMITED")).toBe(true);
    expect(isRetryableGuestChatFailure("INVALID")).toBe(false);
    expect(isRetryableGuestChatFailure("CLOSED")).toBe(false);
    expect(isRetryableGuestChatFailure("DISABLED")).toBe(false);
  });

  it("投递提示文案：QUEUED/SENDING/各失败原因/关闭态，且只有可重试时 canRetry=true", () => {
    const base = buildOptimisticGuestBubble({
      kind: "TEXT",
      content: "在吗",
      clientMsgId: "c:hint",
      createdAt: "2026-12-22T10:00:00.000Z",
      delivery: "QUEUED",
    });
    const queued = guestChatDeliveryHint(base);
    expect(queued?.text).toContain("等待网络");
    expect(queued?.canRetry).toBe(false);

    const sending = guestChatDeliveryHint({ ...base, delivery: "SENDING" });
    expect(sending?.text).toBe("发送中…");

    const rate = guestChatDeliveryHint({
      ...base,
      delivery: "FAILED",
      failureReason: "RATE_LIMITED",
    });
    expect(rate?.canRetry).toBe(true);
    expect(rate?.text).toContain("频繁");

    const invalid = guestChatDeliveryHint({
      ...base,
      delivery: "FAILED",
      failureReason: "INVALID",
    });
    expect(invalid?.canRetry).toBe(false);
    expect(invalid?.tone).toBe("danger");

    const closed = guestChatDeliveryHint(
      { ...base, delivery: "FAILED", failureReason: "NETWORK" },
      { closed: true },
    );
    expect(closed?.text).toContain("本桌已结束");
    expect(closed?.canRetry).toBe(false);
    expect(guestChatDeliveryHint({ ...base, delivery: "SENT" })).toBeNull();
  });

  it("草稿存取：空串删除键，超长截断到 500", () => {
    const storage = memoryStorage();
    writeGuestChatDraft(storage, "会话", "  加一副餐具 ");
    expect(readGuestChatDraft(storage, "会话")).toBe("  加一副餐具 ");
    writeGuestChatDraft(storage, "会话", "字".repeat(600));
    expect(readGuestChatDraft(storage, "会话")).toHaveLength(GUEST_CHAT_CONTENT_MAX);
    writeGuestChatDraft(storage, "会话", "");
    expect(storage.getItem(chatDraftKey("会话"))).toBeNull();
    expect(readGuestChatDraft(storage, "会话")).toBe("");
  });
});
