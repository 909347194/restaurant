/**
 * 单元测试：推送防打扰策略（纯函数）。
 * 口径：21:30–09:00（北京时间）不发推送；排休日（REST_FULL）除排班变动外不发；
 * 公告始终静默送达；排班 / 补卡 / 复核有声。
 */
import { describe, expect, it } from "vitest";
import {
  beijingMinutesOfDay,
  isQuietHours,
  resolvePushPolicy,
} from "../src/modules/notification/notification.policy.js";

/** 构造北京时间（UTC+8）的 Date：hour:minute */
function beijing(hour: number, minute: number): Date {
  return new Date(Date.UTC(2026, 11, 22, hour - 8, minute, 0));
}

describe("安静时段（Asia/Shanghai 21:30–09:00）", () => {
  it("边界：21:29 不静默、21:30 起静默、次日 08:59 仍静默、09:00 恢复、白天不静默", () => {
    expect(isQuietHours(beijing(21, 29))).toBe(false);
    expect(isQuietHours(beijing(21, 30))).toBe(true);
    expect(isQuietHours(beijing(23, 59))).toBe(true);
    expect(isQuietHours(beijing(0, 0))).toBe(true);
    expect(isQuietHours(beijing(8, 59))).toBe(true);
    expect(isQuietHours(beijing(9, 0))).toBe(false);
    expect(isQuietHours(beijing(12, 0))).toBe(false);
  });

  it("按北京时间取分钟数（UTC 15:30 = 北京 23:30，UTC 01:00 = 北京 09:00）", () => {
    expect(beijingMinutesOfDay(new Date("2026-12-22T15:30:00.000Z"))).toBe(23 * 60 + 30);
    expect(beijingMinutesOfDay(new Date("2026-12-22T01:00:00.000Z"))).toBe(9 * 60);
  });
});

describe("按类型 / 排休日判定推送策略", () => {
  const awake = beijing(11, 0);

  it("安静时段：所有类型都不发推送（只落站内）", () => {
    for (const type of ["SCHEDULE_CHANGED", "ATTENDANCE_PATCHED", "ATTENDANCE_REVIEWED", "ANNOUNCEMENT_PUBLISHED"] as const) {
      const policy = resolvePushPolicy({ type, now: beijing(22, 0), isRestDay: false });
      expect(policy).toEqual({ deliver: false, silent: false, reason: "QUIET_HOURS" });
    }
  });

  it("排休日（REST_FULL）：补卡 / 复核 / 公告都不推送；排班变动照常推送（涉及上班安排不能漏）", () => {
    expect(resolvePushPolicy({ type: "ATTENDANCE_PATCHED", now: awake, isRestDay: true })).toEqual({
      deliver: false,
      silent: false,
      reason: "REST_DAY",
    });
    expect(resolvePushPolicy({ type: "ATTENDANCE_REVIEWED", now: awake, isRestDay: true }).deliver).toBe(false);
    expect(resolvePushPolicy({ type: "ANNOUNCEMENT_PUBLISHED", now: awake, isRestDay: true }).deliver).toBe(false);
    expect(resolvePushPolicy({ type: "SCHEDULE_CHANGED", now: awake, isRestDay: true })).toEqual({
      deliver: true,
      silent: false,
      reason: "AUDIBLE",
    });
  });

  it("非排休日：排班 / 补卡 / 复核有声；公告静默送达（不响不震，只进通知栏与通知中心）", () => {
    for (const type of ["SCHEDULE_CHANGED", "ATTENDANCE_PATCHED", "ATTENDANCE_REVIEWED"] as const) {
      expect(resolvePushPolicy({ type, now: awake, isRestDay: false })).toEqual({
        deliver: true,
        silent: false,
        reason: "AUDIBLE",
      });
    }
    expect(resolvePushPolicy({ type: "ANNOUNCEMENT_PUBLISHED", now: awake, isRestDay: false })).toEqual({
      deliver: true,
      silent: true,
      reason: "ANNOUNCEMENT_SILENT",
    });
  });
});
