import type { StoreChatMessage, StoreChatVoiceMessage } from "@restaurant/shared";

/**
 * 门店群媒体纯函数（不依赖 React Native / Expo 运行时，便于单测）：
 * - 图片 URL 解析（服务端返回相对路径 /uploads/chat/xxx.jpg，按 API 根地址补全）；
 * - 语音 Base64 → 字节（播放时写缓存文件）、时长文案、图片气泡展示尺寸；
 * - 文字消息 + 语音内存消息按时间合并为同一消息流。
 */

export type StoreChatLocalStatus = "sending" | "failed";

/** 本地乐观消息（未确认/失败待重试）：沿用服务端消息结构，额外带本地投递状态 */
export interface StoreChatLocalMessage extends StoreChatMessage {
  localStatus: StoreChatLocalStatus;
  localError?: string | null;
}

export type ChatFeedItem =
  | { feedKind: "text"; id: string; createdAt: string; message: StoreChatMessage }
  | { feedKind: "voice"; id: string; createdAt: string; message: StoreChatVoiceMessage };

/**
 * 过滤出尚未被服务端确认的本地消息：同 id 或同 clientMsgId 的已落库/回声消息优先，
 * 避免乐观气泡和 Socket 回声重复显示（与顾客接待 mergeGuestChatFeed 同一口径）。
 */
export function pendingLocalMessages(
  serverMessages: readonly StoreChatMessage[],
  outbox: readonly StoreChatLocalMessage[],
): StoreChatLocalMessage[] {
  const serverIds = new Set(serverMessages.map((message) => message.id));
  const serverClientIds = new Set(
    serverMessages.map((message) => message.clientMsgId).filter(Boolean),
  );
  return outbox.filter(
    (message) => !serverIds.has(message.id) && !serverClientIds.has(message.clientMsgId),
  );
}

/** 服务端相对地址按 API 根地址补全；本地文件/已有绝对地址/data URI 原样返回 */
export function resolveChatMediaUrl(
  url: string | null | undefined,
  apiBaseUrl: string,
): string | null {
  if (!url) return null;
  if (/^(https?:|file:|content:|data:|blob:|ph:|assets-library:)/i.test(url)) return url;
  const origin = apiBaseUrl.replace(/\/api\/v1\/?$/i, "").replace(/\/+$/, "");
  return `${origin}${url.startsWith("/") ? "" : "/"}${url}`;
}

/**
 * expo-image 稳定缓存键：去掉签名 query/hash（同一文件每次下发的 exp/sig 不同）。
 * 仅用于展示缓存，不改变实际请求 URL，签名过期/无权限仍由服务端拒绝。
 */
export function chatImageCacheKey(uri: string): string {
  const clean = uri.split(/[?#]/, 1)[0];
  return clean || uri;
}

/** 原图可接受的上传 MIME（服务端只收 JPEG/PNG/WebP；HEIC 等由 image-prepare 做原尺寸转码兜底） */
export type ChatOriginalMime = "image/jpeg" | "image/png" | "image/webp";

/** 根据本地文件 URI 后缀判断是否可直接作为原图上传；未知/HEIC 返回 null 交给转码兜底 */
export function originalMimeFromUri(uri: string): ChatOriginalMime | null {
  const clean = uri.split("?")[0] ?? uri;
  const ext = /\.([a-zA-Z0-9]+)$/.exec(clean)?.[1]?.toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return null;
}

/** 图片消息判定：kind=IMAGE 且带可用 imageUrl */
export function isImageMessage(message: StoreChatMessage): boolean {
  return message.kind === "IMAGE" && Boolean(message.imageUrl);
}

/**
 * 图片气泡展示尺寸：按原图比例缩进 maxWidth × maxHeight 内，短边保底 88px，
 * 避免超宽/超长截图压成一条线（与微信聊天图片缩略图观感接近）。
 */
export function computeChatImageDisplaySize(
  width: number | null | undefined,
  height: number | null | undefined,
  maxWidth = 196,
  maxHeight = 240,
): { width: number; height: number } {
  // 缺失尺寸时按常见 4:3 照片（320×240）给默认框，避免退化成 1:1 小方块
  const safeW = width && width > 0 ? width : 320;
  const safeH = height && height > 0 ? height : 240;
  // 小图不放大（scale 上限 1），大图等比缩进最大框
  const scale = Math.min(maxWidth / safeW, maxHeight / safeH, 1);
  return {
    width: Math.max(88, Math.round(safeW * scale)),
    height: Math.max(88, Math.round(safeH * scale)),
  };
}

/** 语音条秒数文案（微信式 5″）：最短按 1 秒展示 */
export function formatVoiceSeconds(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return "1″";
  return `${Math.max(1, Math.round(durationMs / 1000))}″`;
}

/** 录音中的计时器文案：00:05 */
export function formatRecordingClock(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor((Number.isFinite(durationMs) ? durationMs : 0) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** 语音 MIME → 缓存文件扩展名（m4a 跨 iOS/Android 播放；web 录制为 webm） */
export function voiceFileExtension(mimeType: string): string {
  return mimeType === "audio/webm" ? ".webm" : ".m4a";
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * 标准 Base64 → Uint8Array（Hermes 环境不假定有 atob/Buffer）。
 * 输入由服务端发送且通过 Zod 校验，非法字符按 0 处理，不抛异常。
 */
export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/[^A-Za-z0-9+/=]/g, "");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const byteLength = Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  const bytes = new Uint8Array(byteLength);
  let out = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_ALPHABET.indexOf(clean[i] ?? "");
    const c1 = BASE64_ALPHABET.indexOf(clean[i + 1] ?? "");
    const c2 = clean[i + 2] === "=" ? 0 : BASE64_ALPHABET.indexOf(clean[i + 2] ?? "");
    const c3 = clean[i + 3] === "=" ? 0 : BASE64_ALPHABET.indexOf(clean[i + 3] ?? "");
    const a = c0 < 0 ? 0 : c0;
    const b = c1 < 0 ? 0 : c1;
    const c = c2 < 0 ? 0 : c2;
    const d = c3 < 0 ? 0 : c3;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (out < byteLength) bytes[out++] = (triple >> 16) & 0xff;
    if (out < byteLength) bytes[out++] = (triple >> 8) & 0xff;
    if (out < byteLength) bytes[out++] = triple & 0xff;
  }
  return bytes;
}

/** 语音内存消息幂等合并：同 id 或同 clientMsgId 替换（ack 回执替换乐观气泡） */
export function upsertVoiceMessage(
  list: readonly StoreChatVoiceMessage[],
  incoming: StoreChatVoiceMessage,
): StoreChatVoiceMessage[] {
  const index = list.findIndex(
    (item) => item.id === incoming.id || item.clientMsgId === incoming.clientMsgId,
  );
  if (index < 0) return [...list, incoming];
  const next = [...list];
  next[index] = incoming;
  return next;
}

/**
 * 合并聊天消息流：落库的文字/图片消息 + 仅内存的语音对讲，按 createdAt 正序排列；
 * 同一毫秒时按 id 稳定排序，保证重渲染顺序不跳。
 */
export function mergeChatFeed(
  textMessages: readonly StoreChatMessage[],
  voiceMessages: readonly StoreChatVoiceMessage[],
): ChatFeedItem[] {
  const items: ChatFeedItem[] = [
    ...textMessages.map((message) => ({
      feedKind: "text" as const,
      id: message.id,
      createdAt: message.createdAt,
      message,
    })),
    ...voiceMessages.map((message) => ({
      feedKind: "voice" as const,
      id: message.id,
      createdAt: message.createdAt,
      message,
    })),
  ];
  items.sort((a, b) => {
    const at = Date.parse(a.createdAt);
    const bt = Date.parse(b.createdAt);
    const av = Number.isNaN(at) ? 0 : at;
    const bv = Number.isNaN(bt) ? 0 : bt;
    if (av !== bv) return av - bv;
    return a.id.localeCompare(b.id);
  });
  return items;
}