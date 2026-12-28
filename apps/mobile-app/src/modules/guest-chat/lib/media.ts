import { manipulateAsync, SaveFormat, type Action } from "expo-image-manipulator";
import { Directory, File, Paths } from "expo-file-system";

import { resolveChatMediaUrl } from "@/src/modules/chat/lib/chat-media";
import { GUEST_CHAT_IMAGE_MAX_BYTES, type GuestChatChannel, type GuestChatMedia } from "../types";

export interface GuestChatPreparedImage {
  uri: string;
  width: number;
  height: number;
  mimeType: "image/jpeg";
  fileName: string;
}

export interface GuestChatMediaSource {
  uri: string;
  headers?: Record<string, string>;
}

function resizeActions(width: number, height: number, maxDimension: number): Action[] {
  const longest = Math.max(width, height);
  if (!Number.isFinite(longest) || longest <= maxDimension) return [];
  return [width >= height ? { resize: { width: maxDimension } } : { resize: { height: maxDimension } }];
}

/**
 * 顾客接待图片上传前压缩（参考微信聊天图片）：
 * - 最长边 ≤1600px，JPEG 0.78；
 * - 文件仍 >5MB 再压到 1200px / 0.62；
 * - 仍超限本地拦截，不把失败请求发到服务端。
 */
export async function prepareGuestChatImageFile(
  uri: string,
  width: number,
  height: number,
): Promise<GuestChatPreparedImage> {
  let result = await manipulateAsync(uri, resizeActions(width, height, 1600), {
    compress: 0.78,
    format: SaveFormat.JPEG,
  });
  let file = new File(result.uri);
  if (file.size > GUEST_CHAT_IMAGE_MAX_BYTES) {
    result = await manipulateAsync(uri, resizeActions(width, height, 1200), {
      compress: 0.62,
      format: SaveFormat.JPEG,
    });
    file = new File(result.uri);
  }
  if (file.size > GUEST_CHAT_IMAGE_MAX_BYTES) {
    throw new Error("图片过大（超过 5MB），请重新选择或裁剪后发送");
  }
  return {
    uri: result.uri,
    width: result.width || width,
    height: result.height || height,
    mimeType: "image/jpeg",
    fileName: `guest-chat-${Date.now()}.jpg`,
  };
}

/**
 * 解析顾客聊天媒体地址：
 * - 优先用 DTO 里的 url/thumbnailUrl（相对 API 根补全）；
 * - 都没有时回退到员工鉴权媒体接口 `/chat/guest/media/:id`，并附带 Bearer token。
 */
export function resolveGuestChatMediaSource(
  media: GuestChatMedia | null | undefined,
  apiBaseUrl: string,
  accessToken: string | null,
  variant: "thumb" | "full" = "thumb",
  channel: GuestChatChannel = "TABLE",
): GuestChatMediaSource | null {
  if (!media) return null;
  const direct =
    variant === "full"
      ? (media.url ?? media.thumbnailUrl ?? null)
      : (media.thumbnailUrl ?? media.url ?? null);
  if (direct) {
    const uri = resolveChatMediaUrl(direct, apiBaseUrl);
    if (uri) return { uri };
  }
  if (!media.id) return null;
  const origin = apiBaseUrl.replace(/\/+$/, "");
  const headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined;
  const path = channel === "INQUIRY" ? "/chat/guest/inquiry/media" : "/chat/guest/media";
  return { uri: `${origin}${path}/${encodeURIComponent(media.id)}`, headers };
}

/**
 * 下载服务端图片到缓存文件（用于保存到手机相册）：保留 Authorization 头，不二次压缩。
 * 调用方负责在 finally 中删除临时文件。
 */
export async function downloadGuestChatMediaToCache(
  source: GuestChatMediaSource,
  media?: GuestChatMedia | null,
): Promise<File> {
  if (/^file:\/\//i.test(source.uri)) return new File(source.uri);
  const dir = new Directory(Paths.cache, "guest-chat-download");
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const mime = media?.mime?.toLowerCase() ?? "";
  const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
  const temp = new File(dir, `guest-chat-${suffix}.${ext}`);
  await File.downloadFileAsync(source.uri, temp, {
    idempotent: true,
    headers: source.headers,
  });
  return temp;
}