/**
 * 顾客接待聊天域每日 sweep（Asia/Shanghai 04:00，固定 UTC+8 无夏令时）：
 * - 只清理 DB 中已不是 OPEN/SETTLED（CLOSED/ABANDONED）或 DB 已不存在的会话；活跃桌台豁免；
 * - Redis 分布式锁保证多实例同一时刻只有一个 sweep 执行；
 * - 清理会话全部 Redis 键与对应媒体对象，并 INCR 全局 resetEpoch；
 * - 对受影响门店广播 store:guest-chat:reset、对每个被清会话广播 consumer:chat:reset，
 *   客户端按 resetEpoch/dayKey 丢弃缓存，不再自行推算 02:00；
 * - 配置：env.GUEST_CHAT_SWEEP_CRON，默认 `0 4 * * *`（仅支持 `分 时 * * *` 每日定点）。
 */
import { randomUUID } from "node:crypto";
import { SOCKET_EVENTS } from "@restaurant/shared";
import { env } from "../../core/config/env.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { emitToConsumerSession, emitToStore } from "../../infra/socket/socket.gateway.js";
import { sessionRepo } from "../session/table-session.repo.js";
import { deleteGuestChatMediaObjects } from "./guest-chat.media.js";
import { guestChatStore } from "./guest-chat.store.js";
import { guestChatDayKey } from "./guest-chat.time.js";

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SWEEP_LOCK_TTL_MS = 120_000;

export interface GuestChatResetSchedule {
  hour: number;
  minute: number;
}

export interface GuestChatSweepResult {
  skipped: boolean;
  resetEpoch: number;
  removedSessionIds: string[];
  removedMediaCount: number;
  resetAt: string;
}

export interface GuestChatPendingReclaimResult {
  reclaimedCount: number;
  reclaimedBytes: number;
  staleIndexCount: number;
}

/** 解析每日 sweep 时间（默认 04:00）；非法配置回退默认并记录告警 */
export function parseGuestChatResetSchedule(
  cron: string = env.GUEST_CHAT_SWEEP_CRON,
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
    "invalid GUEST_CHAT_SWEEP_CRON, fallback to daily 04:00 Asia/Shanghai",
  );
  return { hour: 4, minute: 0 };
}

/** 距离下一次 Asia/Shanghai 定点 sweep 的毫秒数（严格大于 0，不含当前时刻） */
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

function isActiveStatus(status: string): boolean {
  return status === "OPEN" || status === "SETTLED";
}

/**
 * 执行一次 sweep（定时器、测试、运维手工共用）。
 * 仅清 CLOSED/ABANDONED 或 DB 已不存在的会话；OPEN/SETTLED 活跃桌台保留（含跨零点夜宵桌）。
 */
export async function runGuestChatSweep(now: Date = new Date()): Promise<GuestChatSweepResult> {
  const token = randomUUID();
  const acquired = await guestChatStore.acquireSweepLock(token, SWEEP_LOCK_TTL_MS);
  if (!acquired) {
    return {
      skipped: true,
      resetEpoch: await guestChatStore.getResetEpoch(),
      removedSessionIds: [],
      removedMediaCount: 0,
      resetAt: now.toISOString(),
    };
  }
  const startedAt = Date.now();
  try {
    const stores = await guestChatStore.listStores();
    const sessionsByStore = new Map<string, string[]>();
    const allSessionIds: string[] = [];
    for (const storeId of stores) {
      const ids = await guestChatStore.listSessionIdsByStore(storeId);
      if (ids.length === 0) continue;
      sessionsByStore.set(storeId, ids);
      allSessionIds.push(...ids);
    }

    const rows = await sessionRepo.listWithTableByIds(allSessionIds);
    const rowById = new Map(rows.map((row) => [row.session.id, row]));

    const removedByStore = new Map<string, string[]>();
    const removedSessionIds: string[] = [];
    const removedMediaKeys: string[] = [];

    for (const [storeId, ids] of sessionsByStore) {
      for (const sessionId of ids) {
        // 门店咨询线程（scope=STORE）不绑定桌会话，按 30 天滑动 TTL 自然过期，不能被桌聊 sweep 清掉
        // 巡检路径只读不续期；否则每次 sweep 都会把 STORE 线程的 30 天 TTL 重新续满
        const meta = await guestChatStore.peekSessionMeta(sessionId);
        if (meta?.scope === "STORE") continue;
        const row = rowById.get(sessionId);
        // 活跃桌台豁免：OPEN（用餐中）/ SETTLED（待清台）一律保留
        if (row && isActiveStatus(row.session.status)) continue;
        const deleted = await guestChatStore.deleteSession(sessionId);
        const effectiveStoreId = deleted.storeId ?? storeId;
        removedSessionIds.push(sessionId);
        removedMediaKeys.push(...deleted.media.map((item) => item.objectKey));
        const list = removedByStore.get(effectiveStoreId) ?? [];
        list.push(sessionId);
        removedByStore.set(effectiveStoreId, list);
      }
    }

    let resetEpoch = await guestChatStore.getResetEpoch();
    if (removedSessionIds.length > 0) {
      resetEpoch = await guestChatStore.incrementResetEpoch();
      const dayKey = guestChatDayKey(now);
      const removedClosedAt = now.toISOString();
      for (const [storeId, removedIds] of removedByStore) {
        emitToStore(storeId, SOCKET_EVENTS.STORE_GUEST_CHAT_RESET, {
          storeId,
          dayKey,
          resetEpoch,
          removedSessionIds: removedIds,
          removedClosedAt,
        });
      }
      for (const [storeId, removedIds] of removedByStore) {
        for (const sessionId of removedIds) {
          emitToConsumerSession(sessionId, SOCKET_EVENTS.CONSUMER_CHAT_RESET, {
            storeId,
            sessionId,
            dayKey,
            resetEpoch,
          });
        }
      }
      await deleteGuestChatMediaObjects(removedMediaKeys);
    }

    pinoLogger.info(
      {
        event: "guest_chat_sweep",
        resetAt: now.toISOString(),
        removedSessions: removedSessionIds.length,
        removedMedia: removedMediaKeys.length,
        resetEpoch,
        durationMs: Date.now() - startedAt,
      },
      "guest chat sweep finished",
    );
    return {
      skipped: false,
      resetEpoch,
      removedSessionIds,
      removedMediaCount: removedMediaKeys.length,
      resetAt: now.toISOString(),
    };
  } finally {
    await guestChatStore.releaseSweepLock(token).catch((err) => {
      pinoLogger.warn({ err }, "guest chat sweep lock release failed");
    });
  }
}

/**
 * PENDING 媒体回收：上传后超过 30 分钟仍未绑定到消息的图片从 Redis 与对象存储删除。
 * 索引中已无元数据（TTL 过期/已绑定）的旧条目一并清掉，避免 ZSET 无限增长。
 */
export async function runGuestChatPendingMediaReclaim(
  now: Date = new Date(),
): Promise<GuestChatPendingReclaimResult> {
  const cutoffMs = now.getTime() - env.GUEST_CHAT_MEDIA_PENDING_TTL_MS;
  const [pending, indexIds] = await Promise.all([
    guestChatStore.listPendingMediaBefore(cutoffMs),
    guestChatStore.listPendingMediaIndexIdsBefore(cutoffMs),
  ]);
  const foundIds = new Set(pending.map((media) => media.id));
  const staleIndexIds = indexIds.filter((id) => !foundIds.has(id));
  if (staleIndexIds.length > 0) {
    await guestChatStore.removePendingMediaIndex(staleIndexIds);
  }
  let reclaimedBytes = 0;
  for (const media of pending) {
    await guestChatStore.deleteMedia(media.id);
    await deleteGuestChatMediaObjects([media.objectKey]);
    reclaimedBytes += media.size ?? 0;
  }
  if (pending.length > 0) {
    pinoLogger.info(
      {
        event: "guest_chat_pending_media_reclaim",
        reclaimedCount: pending.length,
        reclaimedBytes,
        staleIndexCount: staleIndexIds.length,
      },
      "guest chat pending media reclaimed",
    );
  }
  return {
    reclaimedCount: pending.length,
    reclaimedBytes,
    staleIndexCount: staleIndexIds.length,
  };
}

let timer: NodeJS.Timeout | null = null;
let pendingTimer: NodeJS.Timeout | null = null;
let started = false;

function scheduleNextReset(): void {
  if (!started) return;
  const delay = msUntilNextShanghaiReset(new Date());
  timer = setTimeout(() => {
    timer = null;
    void runGuestChatSweep(new Date())
      .catch((err) => {
        pinoLogger.error({ err }, "guest chat sweep failed");
      })
      .finally(() => {
        scheduleNextReset();
      });
  }, delay);
  timer.unref();
}

/** 启动 sweep 定时器 + PENDING 媒体回收定时器（服务启动时调用一次；不清空媒体，避免误伤活跃桌台） */
export async function startGuestChatCleanup(): Promise<void> {
  if (started) return;
  started = true;
  const schedule = parseGuestChatResetSchedule();
  pinoLogger.info(
    { hour: schedule.hour, minute: schedule.minute, timezone: "Asia/Shanghai" },
    "guest chat sweep scheduled",
  );
  scheduleNextReset();

  // 启动时先回收一轮（上次进程退出遗留的过期 PENDING 文件），之后按间隔扫描
  try {
    await runGuestChatPendingMediaReclaim(new Date());
  } catch (err) {
    pinoLogger.warn({ err }, "guest chat pending media reclaim on startup failed");
  }
  pendingTimer = setInterval(() => {
    void runGuestChatPendingMediaReclaim(new Date()).catch((err) => {
      pinoLogger.error({ err }, "guest chat pending media reclaim failed");
    });
  }, env.GUEST_CHAT_MEDIA_RECLAIM_INTERVAL_MS);
  pendingTimer.unref();
}

/** 停止每日 sweep / PENDING 回收定时器（优雅退出时调用） */
export function stopGuestChatCleanup(): void {
  started = false;
  if (timer) clearTimeout(timer);
  timer = null;
  if (pendingTimer) clearInterval(pendingTimer);
  pendingTimer = null;
}