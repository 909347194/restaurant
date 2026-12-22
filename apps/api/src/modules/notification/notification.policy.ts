/**
 * 远程推送「防打扰」策略（纯函数，便于单测；2026-12-22 用户口径：
 * 为了不影响员工的正常生活，通知要由我们 App 自己分级控制，而不是照搬系统默认一响到底）。
 *
 * 三条规则（按顺序判定）：
 * 1. 安静时段（Asia/Shanghai 21:30–次日 09:00，与门店全天班 09:30–21:30 对齐，下班即静默）：
 *    不发任何远程推送（站内通知照常落库，第二天打开 App 在通知中心/角标里看到）；
 * 2. 排休日（当天排班 = REST_FULL）：除「排班变动」外不发远程推送——
 *    补卡/复核/公告都是知会性质，休息日不打扰；排班变动涉及上班安排，不能漏；
 *    「没有排班记录」不算排休（不误伤新员工/未排班的人）；总部无排班人员不触发本条；
 * 3. 公告：始终「静默送达」——通知栏可见、进通知中心，但不响铃不震动（Android 独立静默渠道，iOS 不带 sound）；
 *    排班变动 / 补卡 / 复核：有声（App 自带轻提示音 gentle_chime.wav，不用系统默认铃音）+ 短震。
 *
 * 说明：安静时段/排休日只抑制「远程推送」，通知落库与 App 内角标/列表/公告悬浮条不受影响，消息不会丢。
 */
import type { NotificationType } from "@restaurant/shared";

/** 安静时段边界（Asia/Shanghai 当日分钟数）：21:30 起静默，09:00 恢复 */
export const QUIET_START_MINUTE = 21 * 60 + 30;
export const QUIET_END_MINUTE = 9 * 60;

/** 当前时刻在北京时间下的「当日分钟数」（中国无夏令时，固定 +08:00） */
export function beijingMinutesOfDay(now: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return (hour % 24) * 60 + minute;
}

/** 是否处于安静时段：21:30 ≤ t 或 t < 09:00 */
export function isQuietHours(now: Date): boolean {
  const minutes = beijingMinutesOfDay(now);
  return minutes >= QUIET_START_MINUTE || minutes < QUIET_END_MINUTE;
}

export type PushReason = "QUIET_HOURS" | "REST_DAY" | "ANNOUNCEMENT_SILENT" | "AUDIBLE";

export interface PushPolicy {
  /** 是否发远程推送；false = 只落站内通知 */
  deliver: boolean;
  /** 送达时是否静默（不响铃不震动，只进通知栏） */
  silent: boolean;
  reason: PushReason;
}

/** 单条通知对某个收件人的推送策略 */
export function resolvePushPolicy(input: {
  type: NotificationType;
  now: Date;
  isRestDay: boolean;
}): PushPolicy {
  if (isQuietHours(input.now)) return { deliver: false, silent: false, reason: "QUIET_HOURS" };
  if (input.isRestDay && input.type !== "SCHEDULE_CHANGED") {
    return { deliver: false, silent: false, reason: "REST_DAY" };
  }
  if (input.type === "ANNOUNCEMENT_PUBLISHED") {
    return { deliver: true, silent: true, reason: "ANNOUNCEMENT_SILENT" };
  }
  return { deliver: true, silent: false, reason: "AUDIBLE" };
}
