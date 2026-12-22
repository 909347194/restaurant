/**
 * 顾客接待推送（Expo Push，复用 device_tokens / sendExpoPush）：
 * - 仅推本店在职、非总部职能域、已注册设备的员工；排除当天 REST_FULL；
 * - 有排班数据时只推当前班次内员工；没有排班数据的小店推全部在职本店员工；
 * - 顾客新消息后 10s 合并推送（15s 节流），2 分钟仍待回复补发一次升级提醒；
 * - 营业桌台（OPEN/SETTLED）的顾客聊天不受 21:30–09:00 安静时段限制（只发当班员工）；
 * - 推送失败不阻塞消息；BullMQ 重试最多 3 次；无效 token 由现有逻辑清理。
 */
import { and, eq, or } from "drizzle-orm";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import {
  GUEST_CHAT_PUSH_TYPE,
  GUEST_CHAT_ROUTE_PREFIX,
  isHqRole,
} from "@restaurant/shared";
import { env } from "../../core/config/env.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { createRedisConnection, getGuestChatRedis } from "../../infra/cache/redis.client.js";
import { db } from "../../infra/db/client.js";
import { employees } from "../employee/employee.table.js";
import { notificationRepo } from "../notification/notification.repo.js";
import { deviceTokens } from "../notification/notification.table.js";
import {
  ANDROID_GUEST_CHAT_CHANNEL_ID,
  GUEST_CHAT_PUSH_SOUND_FILE,
  isPushEnabled,
  sendExpoPush,
  type PushMessage,
  type PushResult,
} from "../notification/notification.push.js";
import { employeeSchedules } from "../schedule/schedule.table.js";
import { sessionRepo } from "../session/table-session.repo.js";
import { storeRepo } from "../store/store.repo.js";
import { guestChatStore } from "./guest-chat.store.js";
import { SHANGHAI_OFFSET_MS, shanghaiDateKey } from "./guest-chat.time.js";

export const GUEST_CHAT_PUSH_QUEUE_NAME = "guest-chat-push";

export interface GuestChatPushJobData {
  sessionId: string;
  storeId: string;
  kind: "INITIAL" | "ESCALATE";
  /** 触发本次任务的顾客消息 seq：升级任务只对同一等待周期生效 */
  seq: number;
}

export type GuestChatPushStatus =
  | "SENT"
  | "SKIPPED"
  | "THROTTLED"
  | "NO_RECIPIENTS"
  | "DISABLED";

export interface GuestChatPushJobResult {
  status: GuestChatPushStatus;
  retryAfterMs?: number;
  sent?: number;
  recipientCount?: number;
}

export interface GuestChatPushJobOptions {
  now?: Date;
  /** 测试注入：替代真实 Expo Push 调用 */
  sendPush?: (messages: readonly PushMessage[]) => Promise<PushResult>;
}

export interface GuestChatPushRecipient {
  employeeId: string;
  tokens: string[];
}

const throttleKey = (sessionId: string) => `gc:push:throttle:${sessionId}`;
const escalateKey = (sessionId: string) => `gc:push:escalate:${sessionId}`;
/** 升级提醒去重 TTL：10 分钟（覆盖一个等待周期） */
const ESCALATE_TTL_MS = 10 * 60 * 1000;

function shanghaiMinutesOfDay(now: Date): number {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

function parseClockMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  return hours * 60 + minutes;
}

function isWithinShift(
  schedule: { startTime: string | null; endTime: string | null },
  minutesNow: number,
): boolean {
  const start = parseClockMinutes(schedule.startTime);
  const end = parseClockMinutes(schedule.endTime);
  if (start === null || end === null) return false;
  if (end > start) return minutesNow >= start && minutesNow < end;
  // 跨夜班次（如 22:00–06:00）
  return minutesNow >= start || minutesNow < end;
}

/**
 * 解析某门店当前应接收顾客接待推送的员工及其设备令牌。
 * - 在职 + 本店（挂门店或挂门店组织节点）+ 非总部职能域 + 有设备令牌；
 * - 门店当天有排班数据：只保留当前班次内且非 REST_FULL 的员工；
 * - 门店当天无排班数据：保留全部候选在职员工。
 */
export async function resolveGuestChatPushRecipients(
  storeId: string,
  now: Date = new Date(),
): Promise<GuestChatPushRecipient[]> {
  const store = await storeRepo.findById(storeId);
  if (!store) return [];

  const storeCondition = store.orgUnitId
    ? or(eq(employees.storeId, storeId), eq(employees.orgUnitId, store.orgUnitId))
    : eq(employees.storeId, storeId);
  const rows = await db
    .select({
      employeeId: employees.id,
      roles: employees.roles,
      token: deviceTokens.token,
    })
    .from(employees)
    .innerJoin(deviceTokens, eq(deviceTokens.employeeId, employees.id))
    .where(and(eq(employees.status, "ACTIVE"), storeCondition));

  const tokensByEmployee = new Map<string, Set<string>>();
  for (const row of rows) {
    if ((row.roles ?? []).some((role) => isHqRole(role))) continue;
    const tokens = tokensByEmployee.get(row.employeeId) ?? new Set<string>();
    tokens.add(row.token);
    tokensByEmployee.set(row.employeeId, tokens);
  }
  if (tokensByEmployee.size === 0) return [];

  const workDate = shanghaiDateKey(now);
  const schedules = await db
    .select({
      employeeId: employeeSchedules.employeeId,
      shiftCode: employeeSchedules.shiftCode,
      startTime: employeeSchedules.startTime,
      endTime: employeeSchedules.endTime,
    })
    .from(employeeSchedules)
    .where(
      and(eq(employeeSchedules.storeId, storeId), eq(employeeSchedules.workDate, workDate)),
    );

  let allowedIds = new Set(tokensByEmployee.keys());
  if (schedules.length > 0) {
    const scheduleByEmployee = new Map(schedules.map((row) => [row.employeeId, row]));
    const minutesNow = shanghaiMinutesOfDay(now);
    allowedIds = new Set<string>();
    for (const employeeId of tokensByEmployee.keys()) {
      const schedule = scheduleByEmployee.get(employeeId);
      if (!schedule) continue;
      if (schedule.shiftCode === "REST_FULL") continue;
      if (!isWithinShift(schedule, minutesNow)) continue;
      allowedIds.add(employeeId);
    }
  }

  const recipients: GuestChatPushRecipient[] = [];
  for (const [employeeId, tokens] of tokensByEmployee) {
    if (!allowedIds.has(employeeId)) continue;
    recipients.push({ employeeId, tokens: [...tokens] });
  }
  return recipients;
}

/** 处理一条延迟推送任务（可测试：注入 now 与 sendPush） */
export async function runGuestChatPushJob(
  data: GuestChatPushJobData,
  options: GuestChatPushJobOptions = {},
): Promise<GuestChatPushJobResult> {
  const now = options.now ?? new Date();
  const sender = options.sendPush ?? sendExpoPush;
  if (!options.sendPush && !isPushEnabled()) {
    return { status: "DISABLED" };
  }

  const meta = await guestChatStore.getSessionMeta(data.sessionId);
  if (!meta || meta.storeId !== data.storeId || meta.closed) {
    return { status: "SKIPPED" };
  }
  // 员工已回复 / 最后一条不是顾客消息：无需推送
  if (meta.lastSenderType !== "GUEST") {
    return { status: "SKIPPED" };
  }
  if (data.kind === "ESCALATE" && meta.seq !== data.seq) {
    // 顾客又发了新消息：旧等待周期作废，由新任务重新计时
    return { status: "SKIPPED" };
  }

  // 桌台已关闭/清台：不推送（营业桌台顾客聊天才允许绕过安静时段）
  const session = await sessionRepo.findWithTable(data.sessionId);
  if (
    !session ||
    (session.session.status !== "OPEN" && session.session.status !== "SETTLED")
  ) {
    return { status: "SKIPPED" };
  }

  const redis = await getGuestChatRedis(1000);
  if (data.kind === "INITIAL") {
    const acquired = await redis.set(
      throttleKey(data.sessionId),
      "1",
      "PX",
      env.GUEST_CHAT_PUSH_THROTTLE_MS,
      "NX",
    );
    if (!acquired) {
      const pttl = await redis.pttl(throttleKey(data.sessionId));
      return { status: "THROTTLED", retryAfterMs: pttl > 0 ? pttl : 1000 };
    }
  } else {
    const first = await redis.set(
      escalateKey(data.sessionId),
      "1",
      "PX",
      ESCALATE_TTL_MS,
      "NX",
    );
    if (!first) return { status: "SKIPPED" };
  }

  const recipients = await resolveGuestChatPushRecipients(meta.storeId, now);
  if (recipients.length === 0) {
    return { status: "NO_RECIPIENTS" };
  }

  const title = `${session.tableName} 桌顾客消息`.slice(0, 80);
  const preview = meta.lastKind === "IMAGE" ? "[图片]" : (meta.lastPreview ?? "").trim();
  const body = (
    data.kind === "ESCALATE" ? "已等待 2 分钟，请尽快回复" : preview || "新消息"
  ).slice(0, 300);

  const messages: PushMessage[] = [];
  for (const recipient of recipients) {
    const unreadCount = await guestChatStore
      .countUnread(recipient.employeeId, data.sessionId)
      .catch(() => 0);
    for (const token of recipient.tokens) {
      messages.push({
        to: token,
        title,
        body,
        data: {
          type: GUEST_CHAT_PUSH_TYPE,
          route: `${GUEST_CHAT_ROUTE_PREFIX}${data.sessionId}`,
          sessionId: data.sessionId,
          storeId: meta.storeId,
          tableName: session.tableName,
          unreadCount,
          kind: data.kind,
        },
        channelId: ANDROID_GUEST_CHAT_CHANNEL_ID,
        sound: GUEST_CHAT_PUSH_SOUND_FILE,
        priority: "high",
      });
    }
  }
  if (messages.length === 0) return { status: "NO_RECIPIENTS" };

  let result: PushResult;
  try {
    result = await sender(messages);
  } catch (err) {
    // 让 BullMQ 按默认退避重试；松开本次节流/升级去重键，避免重试被自己挡住
    if (data.kind === "INITIAL") await redis.del(throttleKey(data.sessionId)).catch(() => {});
    else await redis.del(escalateKey(data.sessionId)).catch(() => {});
    throw err;
  }
  if (result.invalidTokens.length > 0) {
    await notificationRepo.deleteTokens(result.invalidTokens).catch((err) => {
      pinoLogger.warn({ err }, "guest chat push invalid token cleanup failed");
    });
  }
  pinoLogger.info(
    {
      event: "guest_chat_push_sent",
      storeId: meta.storeId,
      sessionId: data.sessionId,
      kind: data.kind,
      recipientCount: recipients.length,
      sent: result.sent,
    },
    "guest chat push sent",
  );
  return { status: "SENT", sent: result.sent, recipientCount: recipients.length };
}

// ============================== BullMQ 队列与 Worker ==============================

let pushQueue: Queue<GuestChatPushJobData> | null = null;
let pushWorker: Worker<GuestChatPushJobData> | null = null;
let queueConnection: ReturnType<typeof createRedisConnection> | null = null;
let workerConnection: ReturnType<typeof createRedisConnection> | null = null;

function queueAvailable(): Queue<GuestChatPushJobData> | null {
  return pushQueue;
}

/**
 * 顾客发新消息后调度：10s 合并推送 + 2 分钟升级提醒（新消息重置升级周期）。
 * 队列未启动（单测 / 非 server 入口）时静默跳过，不影响发消息。
 */
export async function scheduleGuestChatPush(input: {
  sessionId: string;
  storeId: string;
  seq: number;
}): Promise<void> {
  const queue = queueAvailable();
  if (!queue) return;
  try {
    const redis = await getGuestChatRedis(1000);
    await redis.del(escalateKey(input.sessionId));
    await queue.add(
      "initial",
      { sessionId: input.sessionId, storeId: input.storeId, kind: "INITIAL", seq: input.seq },
      { delay: env.GUEST_CHAT_PUSH_DELAY_MS, jobId: `gd-init-${input.sessionId}` },
    );
    await queue.add(
      "escalate",
      { sessionId: input.sessionId, storeId: input.storeId, kind: "ESCALATE", seq: input.seq },
      { delay: env.GUEST_CHAT_PUSH_ESCALATE_MS, jobId: `gd-esc-${input.sessionId}-${input.seq}` },
    );
  } catch (err) {
    pinoLogger.warn({ err, sessionId: input.sessionId }, "guest chat push schedule failed");
  }
}

/** 员工已回复：重置升级提醒状态，延迟任务执行时会因最后一条非顾客消息自动跳过 */
export async function resetGuestChatPushState(sessionId: string): Promise<void> {
  try {
    const redis = await getGuestChatRedis(1000);
    await redis.del(escalateKey(sessionId));
  } catch (err) {
    pinoLogger.warn({ err, sessionId }, "guest chat push reset failed");
  }
}

async function startGuestChatPushWorkerInternal(): Promise<void> {
  if (pushWorker) return;
  const connectionOptions = { maxRetriesPerRequest: null, enableReadyCheck: false };
  queueConnection = createRedisConnection(connectionOptions);
  workerConnection = createRedisConnection(connectionOptions);
  queueConnection.on("error", (err) => {
    pinoLogger.warn({ err }, "guest chat push queue redis error");
  });
  workerConnection.on("error", (err) => {
    pinoLogger.warn({ err }, "guest chat push worker redis error");
  });
  pushQueue = new Queue<GuestChatPushJobData>(GUEST_CHAT_PUSH_QUEUE_NAME, {
    connection: queueConnection as unknown as ConnectionOptions,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 5_000 },
      removeOnComplete: true,
      removeOnFail: true,
    },
  });
  pushWorker = new Worker<GuestChatPushJobData>(
    GUEST_CHAT_PUSH_QUEUE_NAME,
    async (job) => {
      const result = await runGuestChatPushJob(job.data);
      if (result.status === "THROTTLED" && queueAvailable()) {
        await queueAvailable()?.add(
          "initial",
          job.data,
          {
            delay: Math.max(result.retryAfterMs ?? 1000, 500) + 50,
            jobId: `gd-init-retry-${job.data.sessionId}-${Date.now()}`,
          },
        );
      }
      return result;
    },
    {
      connection: workerConnection as unknown as ConnectionOptions,
      concurrency: 4,
    },
  );
  pushWorker.on("failed", (job, err) => {
    pinoLogger.warn(
      { err, jobId: job?.id, kind: job?.data?.kind, sessionId: job?.data?.sessionId },
      "guest chat push job failed",
    );
  });
  pinoLogger.info("guest chat push worker started");
}

/** 启动推送 Worker（server.ts 启动时调用） */
export async function startGuestChatPushWorker(): Promise<void> {
  await startGuestChatPushWorkerInternal();
}

/** 优雅停止推送 Worker 与队列连接 */
export async function stopGuestChatPushWorker(): Promise<void> {
  const worker = pushWorker;
  const queue = pushQueue;
  pushWorker = null;
  pushQueue = null;
  if (worker) {
    await worker.close().catch((err) => {
      pinoLogger.warn({ err }, "guest chat push worker close failed");
    });
  }
  if (queue) {
    await queue.close().catch((err) => {
      pinoLogger.warn({ err }, "guest chat push queue close failed");
    });
  }
  for (const conn of [queueConnection, workerConnection]) {
    if (!conn) continue;
    try {
      await conn.quit();
    } catch {
      conn.disconnect();
    }
  }
  queueConnection = null;
  workerConnection = null;
}