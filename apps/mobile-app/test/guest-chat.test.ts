import { describe, expect, it } from "vitest";

import {
  applyGuestChatMessageToOverview,
  applyGuestChatReadToOverview,
  applyOwnGuestChatReplyToOverview,
  filterGuestChatMessagesSinceReset,
  guestChatMessagePreview,
  guestChatResetBoundaryMs,
  guestChatSenderName,
  guestChatTableViewTitle,
  guestChatThreadPreview,
  guestChatThreadUnreadBadge,
  guestChatThreadSenderPrefix,
  isTableSessionClosedError,
  mergeGuestChatFeed,
  newGuestChatClientMsgId,
  normalizeGuestChatMessage,
  normalizeGuestChatOverview,
  removeGuestChatThreadFromOverview,
  sortGuestChatThreads,
  upsertGuestChatMessage,
} from "@/src/modules/guest-chat/lib/format";
import type {
  GuestChatLocalMessage,
  GuestChatMessage,
  GuestChatOverview,
  GuestChatThreadSummary,
} from "@/src/modules/guest-chat/types";

function message(overrides: Partial<GuestChatMessage> = {}): GuestChatMessage {
  return {
    id: "m1",
    sessionId: "s1",
    tableName: "A08",
    partySize: 2,
    senderType: "GUEST",
    senderName: null,
    senderRoles: [],
    kind: "TEXT",
    content: "你好，来个碗",
    media: null,
    replyToMessageId: null,
    replyTo: null,
    clientMsgId: "c:1",
    createdAt: "2026-12-22T10:00:00.000Z",
    ...overrides,
  };
}

function thread(overrides: Partial<GuestChatThreadSummary> = {}): GuestChatThreadSummary {
  return {
    sessionId: "s1",
    tableName: "A08",
    partySize: 2,
    lastMessage: {
      kind: "TEXT",
      preview: "你好",
      senderType: "GUEST",
      createdAt: "2026-12-22T10:00:00.000Z",
    },
    unreadCount: 1,
    waitingForReply: true,
    lastAt: "2026-12-22T10:00:00.000Z",
    ...overrides,
  };
}

describe("顾客消息归一化与预览", () => {
  it("兼容平铺 mediaId / imageUrl 字段并生成 media", () => {
    const normalized = normalizeGuestChatMessage(
      message({
        kind: "IMAGE",
        content: null,
        media: null as never,
        mediaId: "media-1",
        imageUrl: "/uploads/a.jpg",
        imageWidth: 800,
        imageHeight: 600,
      }),
    );
    expect(normalized.media).toMatchObject({
      id: "media-1",
      url: "/uploads/a.jpg",
      thumbnailUrl: "/uploads/a.jpg",
      width: 800,
      height: 600,
    });
  });

  it("共享契约形态消息（replyTo.mediaId / 无 sessionId）可按本桌会话补齐", () => {
    const normalized = normalizeGuestChatMessage(
      {
        id: "m-shared",
        senderType: "GUEST",
        senderName: null,
        senderRoles: [],
        kind: "IMAGE",
        content: null,
        media: { id: "media-2", mime: "image/jpeg", width: 640, height: 480 },
        replyTo: { id: "m-prev", kind: "IMAGE", content: null, mediaId: "media-1" },
        clientMsgId: "c:shared",
        createdAt: "2026-12-22T10:00:00.000Z",
      } as unknown as GuestChatMessage,
      { sessionId: "s-live", tableName: "C01", partySize: 4 },
    );
    expect(normalized.sessionId).toBe("s-live");
    expect(normalized.tableName).toBe("C01");
    expect(normalized.media).toMatchObject({ id: "media-2", mime: "image/jpeg", width: 640, height: 480 });
    expect(normalized.replyTo?.media).toMatchObject({ id: "media-1" });
  });

  it("消息预览：图片固定 [图片]，文本取内容", () => {
    expect(guestChatMessagePreview({ kind: "IMAGE", content: null })).toBe("[图片]");
    expect(guestChatMessagePreview({ kind: "TEXT", content: "  马上来  " })).toBe("马上来");
    expect(guestChatThreadPreview(null)).toBe("暂无消息");
    expect(
      guestChatThreadPreview({
        kind: "TEXT",
        preview: "  ",
        senderType: "GUEST",
        createdAt: "2026-12-22T10:00:00.000Z",
      }),
    ).toBe("暂无消息");
  });

  it("发送者展示名不依赖游客昵称", () => {
    expect(guestChatSenderName({ senderType: "GUEST", senderName: "张三" })).toBe("本桌顾客");
    expect(guestChatSenderName({ senderType: "STAFF", senderName: "李店长" })).toBe("李店长");
    expect(guestChatSenderName({ senderType: "STAFF", senderName: null })).toBe("同事");
    expect(guestChatSenderName({ senderType: "SYSTEM", senderName: null })).toBe("系统");
  });

  it("线程摘要前缀与桌号", () => {
    expect(guestChatThreadSenderPrefix("GUEST")).toBe("顾客：");
    expect(guestChatThreadSenderPrefix("STAFF")).toBe("已回复：");
    expect(guestChatThreadSenderPrefix("SYSTEM")).toBe("");
    expect(guestChatTableViewTitle("A08", 2)).toBe("A08桌 · 2人");
    expect(guestChatTableViewTitle("A08桌", 0)).toBe("A08桌");
    expect(guestChatTableViewTitle(null, null)).toBe("本桌");
  });

  it("未读角标 0 隐藏、99+ 封顶", () => {
    expect(guestChatThreadUnreadBadge(0)).toBeNull();
    expect(guestChatThreadUnreadBadge(-2)).toBeNull();
    expect(guestChatThreadUnreadBadge(12)).toBe("12");
    expect(guestChatThreadUnreadBadge(120)).toBe("99+");
  });
});

describe("幂等 clientMsgId 与消息去重", () => {
  it("员工回复 clientMsgId 使用 s: 前缀且不超过 64 字符", () => {
    const first = newGuestChatClientMsgId();
    const second = newGuestChatClientMsgId();
    expect(first.startsWith("s:")).toBe(true);
    expect(first.length).toBeLessThanOrEqual(64);
    expect(first).not.toBe(second);
  });

  it("同 id 或同 clientMsgId 的 upsert 不新增条目，以服务端字段为准", () => {
    const existing = message({ id: "m1", clientMsgId: "", senderName: null });
    const saved = message({ id: "m1", clientMsgId: "s:1", senderName: "李店长" });
    const next = upsertGuestChatMessage([existing], saved);
    expect(next).toHaveLength(1);
    expect(next[0]!.senderName).toBe("李店长");

    const optimistic = { ...message({ id: "pending-1", clientMsgId: "s:1" }), localStatus: "sending" as const };
    const listed = upsertGuestChatMessage([optimistic], saved);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.id).toBe("m1");
  });

  it("合并 feed：服务端已有同 clientMsgId 时移除乐观气泡，未确认的保留", () => {
    const server = [message({ id: "m1", clientMsgId: "s:done" })];
    const localA: GuestChatLocalMessage = {
      ...message({ id: "pending-a", clientMsgId: "s:done" }),
      localStatus: "sending",
    };
    const localB: GuestChatLocalMessage = {
      ...message({ id: "pending-b", clientMsgId: "s:pending", createdAt: "2026-12-22T10:00:05.000Z" }),
      localStatus: "failed",
    };
    const feed = mergeGuestChatFeed(server, [localA, localB]);
    expect(feed.map((item) => item.id)).toEqual(["m1", "pending-b"]);
  });
});

describe("overview 增量维护", () => {
  const base: GuestChatOverview = {
    threads: [
      thread({ sessionId: "s1", unreadCount: 1, waitingForReply: true }),
      thread({
        sessionId: "s2",
        tableName: "B02",
        unreadCount: 0,
        waitingForReply: false,
        lastAt: "2026-12-22T09:00:00.000Z",
      }),
    ],
    totalUnread: 1,
    waitingCount: 1,
  };

  it("顾客新消息：该桌未读 +1、置待回复、排序置顶、总未读与待回复重算", () => {
    const next = applyGuestChatMessageToOverview(
      base,
      message({
        id: "m2",
        sessionId: "s2",
        tableName: "B02",
        content: "加水",
        createdAt: "2026-12-22T10:05:00.000Z",
      }),
    )!;
    expect(next.threads[0]!.sessionId).toBe("s2");
    expect(next.threads[0]!.unreadCount).toBe(1);
    expect(next.threads[0]!.waitingForReply).toBe(true);
    expect(next.totalUnread).toBe(2);
    expect(next.waitingCount).toBe(2);
  });

  it("员工回复（其他同事或自己）：不增未读、不清既有未读、不计待回复", () => {
    const otherStaff = message({
      id: "m3",
      senderType: "STAFF",
      senderEmployeeId: "emp-2",
      senderName: "王经理",
      content: "好的",
      createdAt: "2026-12-22T10:06:00.000Z",
    });
    const next = applyGuestChatMessageToOverview(base, otherStaff)!;
    const s1 = next.threads.find((item) => item.sessionId === "s1")!;
    expect(s1.waitingForReply).toBe(false);
    expect(s1.unreadCount).toBe(1);
    expect(s1.lastMessage?.preview).toBe("好的");
  });

  it("自己的回复（HTTP 成功 / Socket 回声）不增未读且清待回复", () => {
    const own = message({
      id: "m4",
      senderType: "STAFF",
      senderEmployeeId: "emp-1",
      senderName: "我",
      content: "马上来",
      createdAt: "2026-12-22T10:07:00.000Z",
    });
    const viaSocket = applyGuestChatMessageToOverview(base, own)!;
    expect(viaSocket.threads.find((item) => item.sessionId === "s1")!.unreadCount).toBe(1);
    expect(viaSocket.threads.find((item) => item.sessionId === "s1")!.waitingForReply).toBe(false);

    const viaHttp = applyOwnGuestChatReplyToOverview(base, own)!;
    expect(viaHttp.threads.find((item) => item.sessionId === "s1")!.waitingForReply).toBe(false);
    expect(viaHttp.waitingCount).toBe(0);
  });

  it("进入单桌已读：只清该桌未读并重算总未读；会话关闭：移除线程", () => {
    const read = applyGuestChatReadToOverview(base, "s1")!;
    expect(read.totalUnread).toBe(0);
    expect(read.threads.find((item) => item.sessionId === "s1")!.unreadCount).toBe(0);
    expect(read.waitingCount).toBe(1);

    const removed = removeGuestChatThreadFromOverview(base, "s1")!;
    expect(removed.threads.map((item) => item.sessionId)).toEqual(["s2"]);
    expect(removed.totalUnread).toBe(0);
    expect(removed.waitingCount).toBe(0);
  });

  it("排序：待回复优先，其次按最近消息倒序；无损归一化", () => {
    const sorted = sortGuestChatThreads([
      thread({ sessionId: "old", waitingForReply: false, lastAt: "2026-12-22T08:00:00.000Z" }),
      thread({ sessionId: "new", waitingForReply: true, lastAt: "2026-12-22T09:00:00.000Z" }),
      thread({ sessionId: "recent", waitingForReply: false, lastAt: "2026-12-22T11:00:00.000Z" }),
    ]);
    expect(sorted.map((item) => item.sessionId)).toEqual(["new", "recent", "old"]);

    const normalized = normalizeGuestChatOverview({
      threads: [
        thread({
          unreadCount: -5,
          lastMessage: null,
        }),
      ],
      totalUnread: 999,
      waitingCount: 999,
    });
    expect(normalized.totalUnread).toBe(0);
    expect(normalized.waitingCount).toBe(1);
    expect(normalized.threads[0]!.lastMessage).toBeNull();
  });
});

describe("每日 02:00 清空边界（服务端时间）", () => {
  it("按 Asia/Shanghai 计算最近一次 02:00 清空时刻", () => {
    // UTC 2026-12-22 18:30 = 上海 2026-12-23 02:30 → 边界为上海 02:00（UTC 18:00）
    expect(guestChatResetBoundaryMs("2026-12-22T18:30:00.000Z")).toBe(
      Date.parse("2026-12-22T18:00:00.000Z"),
    );
    // UTC 2026-12-22 17:30 = 上海 2026-12-23 01:30（尚未到当日 02:00）→ 边界为前一日 02:00
    expect(guestChatResetBoundaryMs("2026-12-22T17:30:00.000Z")).toBe(
      Date.parse("2026-12-21T18:00:00.000Z"),
    );
    expect(guestChatResetBoundaryMs(null)).toBeNull();
    expect(guestChatResetBoundaryMs("not-a-date")).toBeNull();
  });

  it("过滤跨日旧缓存：清空后新消息保留，清空前消息丢弃", () => {
    const serverTime = "2026-12-22T18:30:00.000Z";
    const older = message({ id: "old", createdAt: "2026-12-22T17:59:59.000Z" });
    const fresh = message({ id: "new", createdAt: "2026-12-22T18:00:01.000Z" });
    expect(
      filterGuestChatMessagesSinceReset([older, fresh], serverTime).map((item) => item.id),
    ).toEqual(["new"]);
    // 无有效服务端时间时保持原样，避免客户端时钟异常误删消息
    expect(filterGuestChatMessagesSinceReset([older, fresh], null)).toHaveLength(2);
  });
});

describe("会话关闭错误识别", () => {
  it("409 / 业务码 40909 / TABLE_SESSION_CLOSED 均识别为关闭", () => {
    expect(isTableSessionClosedError({ status: 409, message: "TABLE_SESSION_CLOSED" })).toBe(true);
    expect(
      isTableSessionClosedError({
        status: 409,
        code: 40909,
        message: "请求失败（HTTP 409）",
      }),
    ).toBe(true);
    expect(
      isTableSessionClosedError({
        response: { status: 409, data: { message: "本桌已结束" } },
      }),
    ).toBe(true);
    expect(isTableSessionClosedError({ status: 500, message: "服务异常" })).toBe(false);
    expect(isTableSessionClosedError({ status: 400, code: 40003, message: "图片不合法" })).toBe(false);
  });
});