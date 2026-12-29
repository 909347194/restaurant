import { describe, expect, it } from "vitest";
import type { NotificationItem } from "@restaurant/shared";
import {
  NOTIFICATION_ICON_KEY,
  applyMarkAllRead,
  applyMarkRead,
  formatNotificationTime,
  groupNotificationsByDay,
  resolveGuestChatSessionIdFromPush,
  resolveNotificationRoute,
  unreadBadgeText,
} from "../src/modules/notification/lib/notification-view";

function item(id: string, createdAt: string, readAt: string | null = null): NotificationItem {
  return {
    id,
    type: "SCHEDULE_CHANGED",
    title: "排班有变动",
    body: "12-22 排班已调整",
    data: { route: "/schedule" },
    readAt,
    createdAt,
  };
}

const NOW = new Date(2026, 11, 22, 15, 30, 0).getTime(); // 本地 2026-12-22 15:30

describe("通知展示纯函数", () => {
  it("时间：刚刚 / N 分钟前 / 今天 / 昨天 / 更早（跨年带年份）", () => {
    expect(formatNotificationTime(new Date(NOW - 20_000).toISOString(), NOW)).toBe("刚刚");
    expect(formatNotificationTime(new Date(NOW - 5 * 60_000).toISOString(), NOW)).toBe("5 分钟前");
    expect(formatNotificationTime(new Date(2026, 11, 22, 9, 5).toISOString(), NOW)).toBe("今天 09:05");
    expect(formatNotificationTime(new Date(2026, 11, 21, 22, 40).toISOString(), NOW)).toBe("昨天 22:40");
    expect(formatNotificationTime(new Date(2026, 10, 3, 8, 0).toISOString(), NOW)).toBe("11-03 08:00");
    expect(formatNotificationTime(new Date(2025, 11, 31, 23, 0).toISOString(), NOW)).toBe(
      "2025-12-31 23:00",
    );
    expect(formatNotificationTime("not-a-date", NOW)).toBe("");
  });

  it("分组：按本地自然日分 今天 / 昨天 / 更早，空段省略，组内保序", () => {
    const items = [
      item("a", new Date(2026, 11, 22, 12, 0).toISOString()),
      item("b", new Date(2026, 11, 22, 9, 0).toISOString()),
      item("c", new Date(2026, 11, 21, 20, 0).toISOString()),
      item("d", new Date(2026, 11, 18, 10, 0).toISOString()),
    ];
    const sections = groupNotificationsByDay(items, NOW);
    expect(sections.map((s) => s.label)).toEqual(["今天", "昨天", "更早"]);
    expect(sections[0]?.items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(sections[1]?.items.map((i) => i.id)).toEqual(["c"]);
    expect(sections[2]?.items.map((i) => i.id)).toEqual(["d"]);

    const onlyToday = groupNotificationsByDay([items[0]!], NOW);
    expect(onlyToday.map((s) => s.label)).toEqual(["今天"]);
  });

  it("深链白名单：只放行 /schedule /attendance /announcements，其余（含站外/未开页面）不跳", () => {
    expect(resolveNotificationRoute({ route: "/schedule" })).toBe("/schedule");
    expect(resolveNotificationRoute({ route: "/attendance" })).toBe("/attendance");
    expect(resolveNotificationRoute({ route: "/announcements", announcementId: "x" })).toBe(
      "/announcements",
    );
    expect(resolveNotificationRoute({ route: "/attendance-manage" })).toBeNull();
    expect(resolveNotificationRoute({ route: "https://evil.example" })).toBeNull();
    expect(resolveNotificationRoute({ route: "/my-profile" })).toBeNull();
    expect(resolveNotificationRoute({})).toBeNull();
    expect(resolveNotificationRoute(undefined)).toBeNull();
    // 顾客接待深链：仅放行 /guest-chat/<安全 sessionId>
    expect(
      resolveNotificationRoute({ route: "/guest-chat/11111111-2222-3333-4444-555555555555" }),
    ).toBe("/guest-chat/11111111-2222-3333-4444-555555555555");
    expect(resolveNotificationRoute({ route: "/guest-chat/../../admin" })).toBeNull();
    expect(resolveNotificationRoute({ route: "/guest-chat/short" })).toBeNull();
    expect(resolveNotificationRoute({ route: "/guest-chat/abc?x=1" })).toBeNull();
    // 门店咨询独立深链：仅放行 /guest-chat-inquiry/<安全 threadId>
    expect(
      resolveNotificationRoute({
        route: "/guest-chat-inquiry/11111111-2222-3333-4444-555555555555",
      }),
    ).toBe("/guest-chat-inquiry/11111111-2222-3333-4444-555555555555");
    expect(resolveNotificationRoute({ route: "/guest-chat-inquiry/../../admin" })).toBeNull();
    expect(resolveNotificationRoute({ route: "/guest-chat-inquiry/short" })).toBeNull();
    expect(
      resolveNotificationRoute({
        route: "/guest-chat-inquiry/11111111-2222-3333-4444-555555555555?x=1",
      }),
    ).toBeNull();
  });

  it("GUEST_CHAT_WAITING 推送解析会话 ID（当前会话去重 / 深链）", () => {
    expect(
      resolveGuestChatSessionIdFromPush({
        type: "GUEST_CHAT_WAITING",
        sessionId: "11111111-2222-3333-4444-555555555555",
      }),
    ).toBe("11111111-2222-3333-4444-555555555555");
    expect(resolveGuestChatSessionIdFromPush({ type: "SCHEDULE_CHANGED", sessionId: "x" })).toBeNull();
    expect(resolveGuestChatSessionIdFromPush({ type: "GUEST_CHAT_WAITING" })).toBeNull();
    // 咨询推送走独立深链（无 sessionId 时也能解析 threadId）
    expect(
      resolveGuestChatSessionIdFromPush({
        type: "GUEST_CHAT_WAITING",
        channel: "INQUIRY",
        route: "/guest-chat-inquiry/11111111-2222-3333-4444-555555555555",
      }),
    ).toBe("11111111-2222-3333-4444-555555555555");
  });

  it("未读角标：0 不显示，>99 显示 99+", () => {
    expect(unreadBadgeText(0)).toBe("");
    expect(unreadBadgeText(-3)).toBe("");
    expect(unreadBadgeText(1)).toBe("1");
    expect(unreadBadgeText(12)).toBe("12");
    expect(unreadBadgeText(99)).toBe("99");
    expect(unreadBadgeText(120)).toBe("99+");
    expect(unreadBadgeText(Number.NaN)).toBe("");
  });

  it("乐观标已读：未读减 1 且幂等（已读/不存在的 id 不改）；全部已读归零", () => {
    const list = {
      items: [item("a", "2026-12-22T04:00:00.000Z"), item("b", "2026-12-22T03:00:00.000Z", "2026-12-22T03:10:00.000Z")],
      unreadCount: 1,
    };
    const afterA = applyMarkRead(list, "a", "2026-12-22T07:30:00.000Z");
    expect(afterA.unreadCount).toBe(0);
    expect(afterA.items[0]?.readAt).toBe("2026-12-22T07:30:00.000Z");
    // 已读的不再变
    expect(applyMarkRead(afterA, "a", "later")).toBe(afterA);
    // 不存在的 id 原样返回
    expect(applyMarkRead(afterA, "zzz", "later")).toBe(afterA);

    const twoUnread = {
      items: [item("a", "2026-12-22T04:00:00.000Z"), item("b", "2026-12-22T03:00:00.000Z")],
      unreadCount: 2,
    };
    const all = applyMarkAllRead(twoUnread, "2026-12-22T07:31:00.000Z");
    expect(all.unreadCount).toBe(0);
    expect(all.items.every((i) => i.readAt === "2026-12-22T07:31:00.000Z")).toBe(true);
    // 已全部已读再调用：原样返回
    expect(applyMarkAllRead(all, "later")).toBe(all);
  });

  it("类型 → 图标键一一对应", () => {
    expect(NOTIFICATION_ICON_KEY.SCHEDULE_CHANGED).toBe("schedule");
    expect(NOTIFICATION_ICON_KEY.ATTENDANCE_PATCHED).toBe("attendance");
    expect(NOTIFICATION_ICON_KEY.ATTENDANCE_REVIEWED).toBe("review");
    expect(NOTIFICATION_ICON_KEY.ANNOUNCEMENT_PUBLISHED).toBe("announcement");
  });
});
