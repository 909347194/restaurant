/**
 * 顾客接待聊天图片（当天临时文件，不入库、不落公开静态目录）：
 * - 上传：multipart 字段 `file` + 可选 `sessionId`；校验魔数仅允许 JPEG/PNG/WebP，单张 ≤ 5MB，
 *   文件写入 `uploads/guest-chat/<yyyy-mm-dd>/<uuid>.<ext>`（日期按 Asia/Shanghai）；
 * - 读取：必须经鉴权接口，由 service 校验归属后用 readGuestChatMediaFile 读取，不暴露公开 URL；
 * - 清理：每日 02:00 与启动时删除整个临时目录；进程重启后旧文件即使残留也失去内存元数据不可访问。
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { GUEST_CHAT_IMAGE_MAX_BYTES, GUEST_CHAT_MEDIA_MIMES, ERROR_CODES } from "@restaurant/shared";
import { env } from "../../core/config/env.js";
import { BusinessError } from "../../core/errors/business.error.js";

export type GuestChatImageMime = (typeof GUEST_CHAT_MEDIA_MIMES)[number];
export type GuestChatImageExt = "jpg" | "png" | "webp";

const MIN_IMAGE_BYTES = 32;
/** multipart 边界与字段头额外开销余量 */
export const GUEST_CHAT_MULTIPART_OVERHEAD_BYTES = 256 * 1024;
export const GUEST_CHAT_UPLOAD_LIMIT_BYTES =
  GUEST_CHAT_IMAGE_MAX_BYTES + GUEST_CHAT_MULTIPART_OVERHEAD_BYTES;

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Asia/Shanghai 日期键（YYYY-MM-DD），用于临时文件分目录与每日清空口径 */
export function shanghaiDateKey(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 临时媒体根目录：显式 GUEST_CHAT_UPLOAD_DIR 优先；缺省为 API 进程工作目录下 uploads/guest-chat */
export function guestChatUploadDir(): string {
  return env.GUEST_CHAT_UPLOAD_DIR
    ? path.resolve(env.GUEST_CHAT_UPLOAD_DIR)
    : path.resolve(process.cwd(), "uploads/guest-chat");
}

function invalidMedia(message = "图片格式不符合要求，请重新选择"): BusinessError {
  return new BusinessError(ERROR_CODES.GUEST_CHAT_MEDIA_INVALID, message, 400);
}

/** 按文件头识别格式（不信任客户端 Content-Type / 扩展名，拒绝 SVG/GIF/可执行伪装） */
export function detectGuestChatImageMime(buffer: Buffer): GuestChatImageMime | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function mimeToExt(mime: GuestChatImageMime): GuestChatImageExt {
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  return "jpg";
}

/** 读取图片宽高（仅做展示用，解析失败返回 null；不引入图片处理依赖） */
export function readGuestChatImageDimensions(
  buffer: Buffer,
  mime: GuestChatImageMime,
): { width: number | null; height: number | null } {
  try {
    if (mime === "image/png" && buffer.length >= 24) {
      const width = buffer.readUInt32BE(16);
      const height = buffer.readUInt32BE(20);
      return width > 0 && height > 0 ? { width, height } : { width: null, height: null };
    }
    if (mime === "image/jpeg") {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) break;
        const marker = buffer[offset + 1]!;
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          offset += 2;
          continue;
        }
        if (marker === 0xd9 || marker === 0xda) break;
        const length = buffer.readUInt16BE(offset + 2);
        if (length < 2) break;
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && offset + 8 < buffer.length) {
          const height = buffer.readUInt16BE(offset + 5);
          const width = buffer.readUInt16BE(offset + 7);
          return width > 0 && height > 0 ? { width, height } : { width: null, height: null };
        }
        offset += 2 + length;
      }
    }
    if (mime === "image/webp" && buffer.length >= 30) {
      const chunk = buffer.toString("ascii", 12, 16);
      if (chunk === "VP8X") {
        const width = 1 + buffer.readUIntLE(24, 3);
        const height = 1 + buffer.readUIntLE(27, 3);
        return width > 0 && height > 0 ? { width, height } : { width: null, height: null };
      }
      if (chunk === "VP8 " && buffer.length >= 30) {
        const width = buffer.readUInt16LE(26) & 0x3fff;
        const height = buffer.readUInt16LE(28) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : { width: null, height: null };
      }
      if (chunk === "VP8L" && buffer.length >= 25) {
        const bits = buffer.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        return width > 0 && height > 0 ? { width, height } : { width: null, height: null };
      }
    }
  } catch {
    // 尺寸解析失败不影响上传，客户端按默认比例展示
  }
  return { width: null, height: null };
}

export interface GuestChatUploadedFile {
  buffer: Buffer;
  /** 实际文件头识别出的 MIME */
  mime: GuestChatImageMime;
  width: number | null;
  height: number | null;
  size: number;
}

/** 校验上传图片（大小 + 魔数 + 宽高） */
export function validateGuestChatImageBuffer(buffer: Buffer): GuestChatUploadedFile {
  if (buffer.length < MIN_IMAGE_BYTES) {
    throw invalidMedia("图片文件无效，请重新选择");
  }
  if (buffer.length > GUEST_CHAT_IMAGE_MAX_BYTES) {
    throw invalidMedia("图片不能超过 5MB，请换一张小一点的");
  }
  const mime = detectGuestChatImageMime(buffer);
  if (!mime) {
    throw invalidMedia("仅支持 JPG / PNG / WebP 图片");
  }
  const dims = readGuestChatImageDimensions(buffer, mime);
  return { buffer, mime, width: dims.width, height: dims.height, size: buffer.length };
}

/**
 * 解析聊天图片上传的 multipart 请求体。
 * 路由级 express.raw 已按大小上限把原始字节放进 req.body（Buffer），这里用标准 FormData 解析
 * `file` 与 `sessionId`，不引入额外 multipart 依赖。
 */
export async function parseGuestChatMultipart(
  rawBody: unknown,
  contentType: string | undefined,
): Promise<{ sessionId: string | null; file: GuestChatUploadedFile }> {
  if (!Buffer.isBuffer(rawBody)) throw invalidMedia("图片上传格式无效");
  if (!contentType?.toLowerCase().startsWith("multipart/form-data")) {
    throw invalidMedia("图片上传格式无效");
  }
  let form: FormData;
  try {
    const request = new Request("http://localhost/guest-chat-upload", {
      method: "POST",
      headers: { "content-type": contentType },
      body: new Uint8Array(rawBody),
    });
    form = await request.formData();
  } catch {
    throw invalidMedia("图片上传格式无效");
  }
  const fileEntry = form.get("file");
  if (!fileEntry || typeof fileEntry === "string") {
    throw invalidMedia("请选择要发送的图片");
  }
  let buffer: Buffer;
  try {
    const file = fileEntry as unknown as { arrayBuffer(): Promise<ArrayBuffer> };
    buffer = Buffer.from(await file.arrayBuffer());
  } catch {
    throw invalidMedia("图片文件无效，请重新选择");
  }
  const sessionEntry = form.get("sessionId");
  const sessionId = typeof sessionEntry === "string" && sessionEntry.trim() ? sessionEntry.trim() : null;
  return { sessionId, file: validateGuestChatImageBuffer(buffer) };
}

/** 写入当天临时目录，返回相对 objectKey（如 `2026-12-22/<uuid>.jpg`） */
export async function saveGuestChatMediaFile(
  file: GuestChatUploadedFile,
  now: Date = new Date(),
): Promise<{ objectKey: string; filePath: string }> {
  const dateKey = shanghaiDateKey(now);
  const dir = path.join(guestChatUploadDir(), dateKey);
  await mkdir(dir, { recursive: true });
  const fileName = `${randomUUID()}.${mimeToExt(file.mime)}`;
  const filePath = path.join(dir, fileName);
  await writeFile(filePath, file.buffer, { flag: "wx" });
  return { objectKey: `${dateKey}/${fileName}`, filePath };
}

/** 按 objectKey 读取临时文件（只允许读根目录内文件，杜绝路径穿越） */
export async function readGuestChatMediaFile(objectKey: string): Promise<Buffer> {
  const root = guestChatUploadDir();
  const resolved = path.resolve(root, objectKey);
  if (!resolved.startsWith(`${root}${path.sep}`)) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  try {
    return await readFile(resolved);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
    }
    throw err;
  }
}

/** 删除指定的临时媒体文件（只允许根目录内，路径穿越直接忽略；幂等） */
export async function deleteGuestChatMediaObjects(objectKeys: readonly string[]): Promise<void> {
  const root = guestChatUploadDir();
  await Promise.all(
    objectKeys.map(async (objectKey) => {
      const resolved = path.resolve(root, objectKey);
      if (!resolved.startsWith(`${root}${path.sep}`)) return;
      try {
        await rm(resolved, { force: true });
      } catch {
        // 文件已不存在或权限异常：交给下次清理
      }
    }),
  );
}

/** 清空临时图片目录（仅测试/运维手工调用；正常 sweep 按会话删除，不触碰活跃会话） */
export async function clearGuestChatMediaFiles(): Promise<void> {
  await rm(guestChatUploadDir(), { recursive: true, force: true });
}