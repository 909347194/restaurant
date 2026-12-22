/**
 * 单元测试：Expo Push 消息体（不连库、不发网络）。
 * 提示行为的契约：默认提示音 + normal 优先级 + Android 渠道 id 与 App 端一致 + 不设桌面角标。
 */
import { describe, expect, it } from "vitest";
import {
  ANDROID_NOTIFICATION_CHANNEL_ID,
  buildExpoPushMessage,
  isPushEnabled,
} from "../src/modules/notification/notification.push.js";

describe("Expo Push 消息体", () => {
  it("带默认提示音、normal 优先级、Android 渠道「work」与 data；不带 badge 字段", () => {
    const message = buildExpoPushMessage({
      to: "ExponentPushToken[abc]",
      title: "排班有变动",
      body: "12-22 排班已调整，点开查看最新安排",
      data: { route: "/schedule" },
    });
    expect(message).toEqual({
      to: "ExponentPushToken[abc]",
      title: "排班有变动",
      body: "12-22 排班已调整，点开查看最新安排",
      data: { route: "/schedule" },
      sound: "default",
      priority: "default",
      channelId: ANDROID_NOTIFICATION_CHANNEL_ID,
    });
    expect(ANDROID_NOTIFICATION_CHANNEL_ID).toBe("work");
    expect("badge" in message).toBe(false);
  });

  it("data 缺省时为 {}，不产生 undefined 字段", () => {
    const message = buildExpoPushMessage({ to: "ExponentPushToken[x]", title: "新公告", body: "今晚检修" });
    expect(message.data).toEqual({});
    expect(Object.values(message).every((value) => value !== undefined)).toBe(true);
  });

  it("测试环境不发远程推送（即使开关为 true 也要靠 NODE_ENV=test 兜底）", () => {
    expect(isPushEnabled()).toBe(false);
  });
});
