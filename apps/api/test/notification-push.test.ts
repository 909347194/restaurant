/**
 * 单元测试：Expo Push 消息体（不连库、不发网络）。
 * 提示行为的契约：默认提示音 + normal 优先级 + Android 渠道 id 与 App 端一致 + 不设桌面角标。
 */
import { describe, expect, it } from "vitest";
import {
  ANDROID_NOTICE_CHANNEL_ID,
  ANDROID_NOTIFICATION_CHANNEL_ID,
  PUSH_SOUND_FILE,
  buildExpoPushMessage,
  isPushEnabled,
} from "../src/modules/notification/notification.push.js";

describe("Expo Push 消息体", () => {
  it("有声（排班 / 考勤）：App 自带轻提示音 + normal 优先级 + Android 渠道「work」+ data；不带 badge", () => {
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
      sound: PUSH_SOUND_FILE,
      priority: "default",
      channelId: ANDROID_NOTIFICATION_CHANNEL_ID,
    });
    expect(PUSH_SOUND_FILE).toBe("gentle_chime.wav");
    expect(ANDROID_NOTIFICATION_CHANNEL_ID).toBe("work");
    expect("badge" in message).toBe(false);
  });

  it("静默（公告）：不带 sound（iOS 不响），走 Android 静默渠道「notice」，其余字段照常", () => {
    const message = buildExpoPushMessage({
      to: "ExponentPushToken[abc]",
      title: "新公告",
      body: "今晚停电检修",
      data: { route: "/announcements", type: "ANNOUNCEMENT_PUBLISHED" },
      silent: true,
    });
    expect(message).toEqual({
      to: "ExponentPushToken[abc]",
      title: "新公告",
      body: "今晚停电检修",
      data: { route: "/announcements", type: "ANNOUNCEMENT_PUBLISHED" },
      priority: "default",
      channelId: ANDROID_NOTICE_CHANNEL_ID,
    });
    expect("sound" in message).toBe(false);
    expect(ANDROID_NOTICE_CHANNEL_ID).toBe("notice");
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
