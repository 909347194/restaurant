/**
 * 顾客接待聊天域每日清理（Asia/Shanghai 02:00，固定 UTC+8 无夏令时）：
 * - 触发：清空全部内存态（消息 / 会话元信息 / 幂等索引 / 媒体元数据 / 员工已读水位）
 *   并递归删除当天临时图片目录；只清顾客聊天域，不影响员工群、订单与桌台会话；
 * - 启动：内存天然为空，同时清理临时目录中上次进程残留的图片文件；
 * - 配置：env.GUEST_CHAT_DAILY_RESET_CRON，默认 `0 2 * * *`（仅支持 `分 时 * * *` 每日定点）；
 * - 清空后不发 Socket 事件，客户端通过 30s 兜底轮询/聚焦重拉感知空态。
 */
import { env } from "../../core/config/env.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { clearGuestChatMediaFiles } from "./guest-chat.media.js";
import { guestChatStore, type GuestChatStoreCounts } from "./guest-chat.store.js";

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface GuestChatResetSchedule {
  hour: number;
  minute: number;
}

/** 解析每日清空时间（默认 02:00）；非法配置回退默认并记录告警 */
export function parseGuestChatResetSchedule(
  cron: string = env.GUEST_CHAT_DAILY_RESET_CRON,
): GuestChatResetSchedule {
  const match = /^\s*(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*\s*$/.exec(cron ?? "");
  if (match) {
    const minute = Number(match[1]);
    const hour = Number(match[2]);
    if (minute >= 0 && minute <= 59 && hour >= 0 && hour <= 23) {
      return { hour, minute };
    }
  }
  pinoLogger.warn(
    { cron },
    "invalid GUEST_CHAT_DAILY_RESET_CRON, fallback to daily 02:00 Asia/Shanghai",
  );
  return { hour: 2, minute: 0 };
}

/** 距离下一次 Asia/Shanghai 定点清空的毫秒数（严格大于 0，不含当前时刻） */
export function msUntilNextShanghaiReset(
  now: Date = new Date(),
  schedule: GuestChatResetSchedule = parseGuestChatResetSchedule(),
): number {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const targetUtc =
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
      schedule.hour,
      schedule.minute,
      0,
      0,
    ) - SHANGHAI_OFFSET_MS;
  let target = targetUtc;
  if (target <= now.getTime()) target += DAY_MS;
  return target - now.getTime();
}

/** 执行一次清空（定时器与测试共用）；返回清空前的内存规模 */
export async function runGuestChatDailyReset(now: Date = new Date()): Promise<{
  removed: GuestChatStoreCounts;
  resetAt: string;
}> {
  const removed = guestChatStore.resetAll();
  await clearGuestChatMediaFiles();
  pinoLogger.info(
    { event: "guest_chat_daily_reset", resetAt: now.toISOString(), removed },
    "guest chat memory and temporary media cleared",
  );
  return { removed, resetAt: now.toISOString() };
}

let timer: NodeJS.Timeout | null = null;
let started = false;

function scheduleNextReset(): void {
  if (!started) return;
  const delay = msUntilNextShanghaiReset(new Date());
  timer = setTimeout(() => {
    timer = null;
    void runGuestChatDailyReset(new Date())
      .catch((err) => {
        pinoLogger.error({ err }, "guest chat daily reset failed");
      })
      .finally(() => {
        scheduleNextReset();
      });
  }, delay);
  timer.unref();
}

/** 启动每日清理定时器 + 清理启动前残留的临时媒体目录（服务启动时调用一次，先清理完再监听端口） */
export async function startGuestChatCleanup(): Promise<void> {
  if (started) return;
  started = true;
  try {
    await clearGuestChatMediaFiles();
  } catch (err) {
    pinoLogger.warn({ err }, "failed to clear residual guest chat media on startup");
  }
  const schedule = parseGuestChatResetSchedule();
  pinoLogger.info(
    { hour: schedule.hour, minute: schedule.minute, timezone: "Asia/Shanghai" },
    "guest chat daily cleanup scheduled",
  );
  scheduleNextReset();
}

/** 停止每日清理定时器（优雅退出时调用） */
export function stopGuestChatCleanup(): void {
  started = false;
  if (timer) clearTimeout(timer);
  timer = null;
}