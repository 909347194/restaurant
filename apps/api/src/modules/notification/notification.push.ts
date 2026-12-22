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
}

export interface PushResult {
  sent: number;
  invalidTokens: string[];
}

/**
 * Android 通知渠道 id（与 App 端 `ANDROID_CHANNEL_ID` 是同一份契约，改动须两端同步）。
 * 渠道在 App 端创建：「业务通知」DEFAULT 重要性（有声音 + 标准震动、不 heads-up 打断）、默认提示音。
 * 单独建渠道（而不是用 default）是为了后续能独立调整提示行为而不影响其它通知。
 */
export const ANDROID_NOTIFICATION_CHANNEL_ID = "work";

/**
 * Expo Push 消息体（纯函数，便于单测）。
 * - sound: "default"：iOS 跟随系统提示音（手机静音/勿扰时由系统决定不响，App 不自作主张）；
 * - priority: "default"：不要求高优先级强唤醒，省电且不打断；
 * - channelId：Android 8+ 指向 App 创建的「业务通知」渠道，声音/震动由渠道统一决定；
 * - 不带 badge：未读数由 App 内铃铛角标维护（群聊 + 通知同一套），不设桌面角标避免双口径。
 */
export function buildExpoPushMessage(message: PushMessage) {
  return {
    to: message.to,
    title: message.title,
    body: message.body,
    data: message.data ?? {},
    sound: "default",
    priority: "default",
    channelId: ANDROID_NOTIFICATION_CHANNEL_ID,
  };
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
