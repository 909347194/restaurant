/**
 * 远程推送发送（Expo Push Service，尽力而为旁路）。
 *
 * 边界：
 * - 只用 Node 内置 fetch，不引入新依赖；不阻塞业务响应（service 里 fire-and-forget，失败只记日志）；
 * - `EXPO_PUSH_ENABLED` 默认关闭、测试环境永远不发真实网络请求；
 * - Expo Push 单次请求最多 100 条，按 100 分片；
 * - 返回 DeviceNotRegistered / InvalidCredentials 的令牌由调用方清理（避免长期堆积死令牌）。
 */
import { env } from "../../core/config/env.js";
import { pinoLogger } from "../../core/middleware/logger.js";

export interface PushMessage {
  to: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /** true = 静默送达（不响铃不震动）：公告专用；省略/false 为有声（App 自带轻提示音） */
  silent?: boolean;
  /** Android 渠道 id；省略时按 silent 走 work / notice */
  channelId?: string;
  /** iOS 提示音文件名；undefined=默认提示音，null=不带 sound 字段（无声） */
  sound?: string | null;
  priority?: "default" | "normal" | "high";
}

export interface PushResult {
  sent: number;
  invalidTokens: string[];
}

/**
 * Android 通知渠道 id（与 App 端 `WORK_CHANNEL_ID` / `NOTICE_CHANNEL_ID` 是同一份契约，改动须两端同步）。
 * App 端在取 token 之前先把两个渠道建好（Expo 文档：channelId 指向设备上不存在的渠道时通知不会被展示）：
 * - work「排班与考勤」：DEFAULT 重要性（有声音 + 短震，不 heads-up 打断），提示音用 App 自带轻提示音；
 * - notice「公告」：LOW 重要性 + 无声音 + 不震动，只进通知栏/通知中心（低打扰）。
 */
export const ANDROID_NOTIFICATION_CHANNEL_ID = "work";
export const ANDROID_NOTICE_CHANNEL_ID = "notice";
/** 顾客接待专用 Android 高优先级渠道（App 端必须同名创建，含独立提示音与震动序列） */
export const ANDROID_GUEST_CHAT_CHANNEL_ID = "guest_chat";

/** App 自带轻提示音文件名（expo-notifications config plugin `sounds` 打进包；iOS 推送 sound 字段用文件名） */
export const PUSH_SOUND_FILE = "gentle_chime.wav";
/** 顾客接待提示音文件名（与轻提示音区分，App 端打包同名文件） */
export const GUEST_CHAT_PUSH_SOUND_FILE = "guest_chat_alert.wav";

/**
 * Expo Push 消息体（纯函数，便于单测）。
 * - 有声（排班 / 考勤）：iOS `sound: "gentle_chime.wav"`（App 自带柔和双音，不用系统默认铃音；
 *   手机静音/专注模式时由系统决定不响）；Android 由 work 渠道决定声音与短震；
 * - 静默（公告）：不带 `sound` 字段（iOS 不响），Android 走 notice 静默渠道；横幅/通知栏/通知中心照常可见；
 * - priority: "default"：不要求高优先级强唤醒；
 * - 不带 badge：未读数由 App 内铃铛角标维护（群聊 + 通知同一套），不设桌面角标避免双口径。
 */
export function buildExpoPushMessage(message: PushMessage) {
  const silent = message.silent === true;
  const channelId =
    message.channelId ??
    (silent ? ANDROID_NOTICE_CHANNEL_ID : ANDROID_NOTIFICATION_CHANNEL_ID);
  const base = {
    to: message.to,
    title: message.title,
    body: message.body,
    data: message.data ?? {},
    priority: message.priority ?? "default",
    channelId,
  };
  if (silent || message.sound === null) return base;
  return { ...base, sound: message.sound ?? PUSH_SOUND_FILE };
}

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const CHUNK_SIZE = 100;
const TIMEOUT_MS = 5_000;

/** 是否真的发远程推送：开关打开且不是测试环境（测试永远不发外部请求） */
export function isPushEnabled(): boolean {
  return env.EXPO_PUSH_ENABLED && env.NODE_ENV !== "test";
}

interface ExpoTicket {
  status?: string;
  details?: { error?: string };
}

export async function sendExpoPush(messages: readonly PushMessage[]): Promise<PushResult> {
  const invalidTokens: string[] = [];
  if (!isPushEnabled() || messages.length === 0) return { sent: 0, invalidTokens };

  let sent = 0;
  for (let offset = 0; offset < messages.length; offset += CHUNK_SIZE) {
    const chunk = messages.slice(offset, offset + CHUNK_SIZE);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          ...(env.EXPO_PUSH_ACCESS_TOKEN
            ? { Authorization: `Bearer ${env.EXPO_PUSH_ACCESS_TOKEN}` }
            : {}),
        },
        body: JSON.stringify(
          chunk.map(buildExpoPushMessage),
        ),
        signal: controller.signal,
      });
      if (!response.ok) {
        pinoLogger.warn({ status: response.status }, "Expo Push 请求失败");
        continue;
      }
      const payload = (await response.json()) as { data?: ExpoTicket[] };
      const tickets = Array.isArray(payload.data) ? payload.data : [];
      tickets.forEach((ticket, index) => {
        if (ticket.status === "ok") {
          sent += 1;
          return;
        }
        const code = ticket.details?.error;
        if (code === "DeviceNotRegistered" || code === "InvalidCredentials") {
          const token = chunk[index]?.to;
          if (token) invalidTokens.push(token);
        }
      });
    } catch (error) {
      pinoLogger.warn({ err: String(error) }, "Expo Push 请求异常（忽略，不阻塞业务）");
    } finally {
      clearTimeout(timer);
    }
  }
  return { sent, invalidTokens };
}
