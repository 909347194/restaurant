/**
 * 顾客接待 / 门店咨询推送（Expo Push，复用 device_tokens / sendExpoPush）：
 * - 仅推本店在职、非总部职能域、已注册设备的员工；排除当天 REST_FULL；
 * - 有排班数据时只推当前班次内员工；没有排班数据的小店推全部在职本店员工；
 * - 顾客新消息后 10s 合并推送（15s 节流），2 分钟仍待回复补发一次升级提醒；
 * - 桌聊（scope=TABLE）走桌会话校验；门店咨询（scope=STORE）走咨询线程与 inquiryEnabled 校验；
 * - 营业桌台（OPEN/SETTLED）的顾客聊天不受 21:30–09:00 安静时段限制（只发当班员工）；
 * - 推送失败不阻塞消息；BullMQ 重试最多 3 次；无效 token 由现有逻辑清理。
 */
import { and, eq, or } from "drizzle-orm";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import {
  GUEST_CHAT_PUSH_TYPE,
  GUEST_CHAT_ROUTE_PREFIX,
  STORE_INQUIRY_ROUTE_PREFIX,
  isHqRole,
} from "@restaurant/shared";
import { env } from "../../core/config/env.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { consumeRateLimit } from "../../core/middleware/rate-limit.js";
import { createRedisConnection, getGuestChatRedis } from "../../infra/cache/redis.client.js";
import { db } from "../../infra/db/client.js";
import { loadStoreConsumerSettings } from "../consumer/consumer.config.service.js";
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
  /** 桌聊为 sessionId；门店咨询为 threadId（同一队列，按 channel 区分目标类型） */
  sessionId: string;
  storeId: string;
  kind: "INITIAL" | "ESCALATE";
  /** 触发本次任务的顾客消息 seq：升级任务只对同一等待周期生效 */
  seq: number;
  /** 缺省 TABLE：历史/桌聊任务保持兼容；STORE：门店咨询线程 */
  channel?: "TABLE" | "STORE";
}

export type GuestChatPushStatus =
  | "SENT"
  | "SKIPPED"
  | "THROTTLED"
  | "NO_RECIPIENTS"
  | "SUPPRESSED"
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

const throttleKey = (targetId: string, channel: "TABLE" | "STORE" = "TABLE") =>
  channel === "STORE" ? `gc:push:inquiry:throttle:${targetId}` : `gc:push:throttle:${targetId}`;
const escalateKey = (targetId: string, channel: "TABLE" | "STORE" = "TABLE") =>
  channel === "STORE" ? `gc:push:inquiry:escalate:${targetId}` : `gc:push:escalate:${targetId}`;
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

  const channel: "TABLE" | "STORE" = data.channel ?? "TABLE";
  // 推送任务属于巡检/延迟触发，只读 peek 不续期 TTL（避免被反复推送的旧会话永不过期）
  const meta = await guestChatStore.peekSessionMeta(data.sessionId);
  if (!meta || meta.storeId !== data.storeId || meta.closed) {
    return { status: "SKIPPED" };
  }
  if ((channel === "STORE") !== (meta.scope === "STORE")) {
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

  let tableName: string;
  let storeName = "";
  if (channel === "STORE") {
    const [settings, store] = await Promise.all([
      loadStoreConsumerSettings(data.storeId),
      storeRepo.findById(data.storeId),
    ]);
    if (!settings.inquiryEnabled || !store) return { status: "SKIPPED" };
    tableName = meta.guestLabel ?? "门店访客";
    storeName = store.name;
  } else {
    // 桌台已关闭/清台：不推送（营业桌台顾客聊天才允许绕过安静时段）
    const session = await sessionRepo.findWithTable(data.sessionId);
    if (
      !session ||
      (session.session.status !== "OPEN" && session.session.status !== "SETTLED")
    ) {
      return { status: "SKIPPED" };
    }
    tableName = session.tableName;
  }

  const redis = await getGuestChatRedis(1000);
  if (data.kind === "INITIAL") {
    const acquired = await redis.set(
      throttleKey(data.sessionId, channel),
      "1",
      "PX",
      env.GUEST_CHAT_PUSH_THROTTLE_MS,
      "NX",
    );
    if (!acquired) {
      const pttl = await redis.pttl(throttleKey(data.sessionId, channel));
      return { status: "THROTTLED", retryAfterMs: pttl > 0 ? pttl : 1000 };
    }
  } else {
    const first = await redis.set(
      escalateKey(data.sessionId, channel),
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

  const title =
    channel === "STORE"
      ? `门店咨询 · ${tableName}`.slice(0, 80)
      : `${tableName} 桌顾客消息`.slice(0, 80);
  const preview = meta.lastKind === "IMAGE" ? "[图片]" : (meta.lastPreview ?? "").trim();
  const body = (
    data.kind === "ESCALATE" ? "已等待 2 分钟，请尽快回复" : preview || "新消息"
  ).slice(0, 300);
  // 门店咨询按「门店」再做一层推送预算：攻击者轮换 IP/批量建线程时，员工手机不会被无上限轰炸；
  // 被抑制的消息仍会正常入库、实时事件与未读角标照常生效，员工打开 App 仍能看到。
  if (channel === "STORE" && env.GUEST_CHAT_RATE_LIMIT_ENABLED) {
    const storeBudget = await consumeRateLimit(
      "store-inquiry-push-store",
      meta.storeId,
      env.STORE_INQUIRY_PUSH_STORE_BURST,
      env.STORE_INQUIRY_PUSH_STORE_WINDOW_MS,
    );
    if (!storeBudget.allowed) {
      pinoLogger.warn(
        {
          event: "guest_chat_push_store_suppressed",
          storeId: meta.storeId,
          sessionId: data.sessionId,
          kind: data.kind,
        },
        "store inquiry push suppressed by store-level budget",
      );
      return { status: "SUPPRESSED" };
    }
  }

  const route =
    channel === "STORE"
      ? `${STORE_INQUIRY_ROUTE_PREFIX}${data.sessionId}`
      : `${GUEST_CHAT_ROUTE_PREFIX}${data.sessionId}`;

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
          ...(channel === "STORE"
            ? {
                channel: "INQUIRY",
                threadId: data.sessionId,
                storeName,
              }
            : {}),
          route,
          sessionId: data.sessionId,
          storeId: meta.storeId,
          tableName,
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
    if (data.kind === "INITIAL") {
      await redis.del(throttleKey(data.sessionId, channel)).catch(() => {});
    } else {
      await redis.del(escalateKey(data.sessionId, channel)).catch(() => {});
    }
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
      channel,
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

/**
 * 门店咨询：顾客发来新咨询后调度（10s 合并 + 2 分钟升级提醒，与桌聊同一套节流策略）。
 * 队列未启动（单测 / 非 server 入口）时静默跳过，不影响发消息。
 */
export async function scheduleStoreInquiryPush(input: {
  threadId: string;
  storeId: string;
  seq: number;
}): Promise<void> {
  const queue = queueAvailable();
  if (!queue) return;
  try {
    const redis = await getGuestChatRedis(1000);
    await redis.del(escalateKey(input.threadId, "STORE"));
    await queue.add(
      "inquiry-initial",
      {
        sessionId: input.threadId,
        storeId: input.storeId,
        kind: "INITIAL",
        seq: input.seq,
        channel: "STORE",
      },
      { delay: env.GUEST_CHAT_PUSH_DELAY_MS, jobId: `gi-init-${input.threadId}` },
    );
    await queue.add(
      "inquiry-escalate",
      {
        sessionId: input.threadId,
        storeId: input.storeId,
        kind: "ESCALATE",
        seq: input.seq,
        channel: "STORE",
      },
      {
        delay: env.GUEST_CHAT_PUSH_ESCALATE_MS,
        jobId: `gi-esc-${input.threadId}-${input.seq}`,
      },
    );
  } catch (err) {
    pinoLogger.warn({ err, threadId: input.threadId }, "store inquiry push schedule failed");
  }
}

/** 员工已回复门店咨询：重置升级提醒状态（延迟任务执行时会因最后一条非顾客消息自动跳过） */
export async function resetStoreInquiryPushState(threadId: string): Promise<void> {
  try {
    const redis = await getGuestChatRedis(1000);
    await redis.del(escalateKey(threadId, "STORE"));
  } catch (err) {
    pinoLogger.warn({ err, threadId }, "store inquiry push reset failed");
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
            jobId: `${job.data.channel === "STORE" ? "gi" : "gd"}-init-retry-${job.data.sessionId}-${Date.now()}`,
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
      {
        err,
        jobId: job?.id,
        channel: job?.data?.channel ?? "TABLE",
        kind: job?.data?.kind,
        sessionId: job?.data?.sessionId,
      },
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