/**
 * 顾客接待聊天图片（临时媒体，不落业务表、不暴露公开静态目录）：
 * - 上传：busboy 流式解析 multipart（字段 `file` + 可选 `sessionId`），单张 ≤ 5MB，
 *   按魔数仅允许 JPEG/PNG/WebP；单文件有界缓冲，不再整包 express.raw + FormData 多次拷贝；
 * - 存储：经 MediaStorage（local 本地 / s3 私有桶），objectKey = `<storeId>/<sessionId>/<uuid>.<ext>`；
 * - 读取：必须经鉴权接口，由 service 校验归属后读取；
 * - 清理：04:00 sweep 按会话删对象；PENDING 媒体超过 30 分钟由回收任务删对象。
 */
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import busboy from "busboy";
import { GUEST_CHAT_IMAGE_MAX_BYTES, GUEST_CHAT_MEDIA_MIMES, ERROR_CODES } from "@restaurant/shared";
import { BusinessError } from "../../core/errors/business.error.js";
import {
  getGuestChatMediaStorage,
  guestChatUploadDir,
} from "./guest-chat.storage.js";

export type GuestChatImageMime = (typeof GUEST_CHAT_MEDIA_MIMES)[number];
export type GuestChatImageExt = "jpg" | "png" | "webp";

const MIN_IMAGE_BYTES = 32;
/** multipart 边界与字段头额外开销余量（仅用于 HTTP 层粗上限） */
export const GUEST_CHAT_MULTIPART_OVERHEAD_BYTES = 64 * 1024;
export const GUEST_CHAT_UPLOAD_LIMIT_BYTES =
  GUEST_CHAT_IMAGE_MAX_BYTES + GUEST_CHAT_MULTIPART_OVERHEAD_BYTES;

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Asia/Shanghai 日期键（YYYY-MM-DD） */
export function shanghaiDateKey(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export { guestChatUploadDir };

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
 * busboy 流式解析 multipart/form-data：只保留当前单文件的有界缓冲（≤5MB），
 * 杜绝 express.raw 整包 + FormData 多次拷贝带来的内存峰值。
 */
export function parseGuestChatMultipartStream(
  stream: NodeJS.ReadableStream,
  contentType: string | undefined,
): Promise<{ sessionId: string | null; file: GuestChatUploadedFile }> {
  if (!contentType?.toLowerCase().startsWith("multipart/form-data")) {
    return Promise.reject(invalidMedia("图片上传格式无效"));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let sessionId: string | null = null;
    let fileSeen = false;
    let tooLarge = false;
    let tooManyFiles = false;
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    const fail = (err: BusinessError): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    let parser: busboy.Busboy;
    try {
      parser = busboy({
        headers: { "content-type": contentType },
        limits: {
          fileSize: GUEST_CHAT_IMAGE_MAX_BYTES,
          files: 1,
          fields: 4,
          fieldSize: 256,
          parts: 6,
        },
      });
    } catch {
      reject(invalidMedia("图片上传格式无效"));
      return;
    }

    parser.on("field", (name, value, info) => {
      if (name === "sessionId" && !info.valueTruncated) {
        const trimmed = value.trim();
        sessionId = trimmed || null;
      }
    });

    parser.on("file", (name, fileStream, info) => {
      if (name !== "file" || fileSeen) {
        fileStream.resume();
        return;
      }
      fileSeen = true;
      // 不信任 info.mimeType；只防明显非图片类型直接拒绝，最终以魔数为准
      if (info.mimeType && !/^image\/(jpeg|png|webp)$/i.test(info.mimeType)) {
        fileStream.resume();
        fail(invalidMedia("仅支持 JPG / PNG / WebP 图片"));
        return;
      }
      fileStream.on("limit", () => {
        tooLarge = true;
      });
      fileStream.on("data", (chunk: Buffer) => {
        if (tooLarge) return;
        totalBytes += chunk.length;
        if (totalBytes > GUEST_CHAT_IMAGE_MAX_BYTES) {
          tooLarge = true;
          return;
        }
        chunks.push(chunk);
      });
      fileStream.on("error", () => fail(invalidMedia("图片文件无效，请重新选择")));
    });

    parser.on("filesLimit", () => {
      tooManyFiles = true;
    });
    parser.on("fieldsLimit", () => fail(invalidMedia("图片上传参数无效")));
    parser.on("partsLimit", () => fail(invalidMedia("图片上传格式无效")));
    parser.on("error", () => fail(invalidMedia("图片上传格式无效")));

    parser.on("close", () => {
      if (settled) return;
      if (tooManyFiles) return fail(invalidMedia("一次只能上传一张图片"));
      if (tooLarge) return fail(invalidMedia("图片不能超过 5MB，请换一张小一点的"));
      if (!fileSeen) return fail(invalidMedia("请选择要发送的图片"));
      try {
        const file = validateGuestChatImageBuffer(Buffer.concat(chunks));
        settled = true;
        resolve({ sessionId, file });
      } catch (err) {
        fail(err instanceof BusinessError ? err : invalidMedia("图片文件无效，请重新选择"));
      }
    });

    stream.on("error", () => fail(invalidMedia("图片上传中断，请重试")));
    stream.pipe(parser);
  });
}

/** 写入媒体存储，返回 objectKey（`<storeId>/<sessionId>/<uuid>.<ext>`） */
export async function saveGuestChatMediaFile(
  file: GuestChatUploadedFile,
  scope: { storeId: string; sessionId: string },
): Promise<{ objectKey: string }> {
  const extension = mimeToExt(file.mime);
  const objectKey = `${scope.storeId}/${scope.sessionId}/${randomUUID()}.${extension}`;
  await getGuestChatMediaStorage().putObject(objectKey, file.buffer, file.mime);
  return { objectKey };
}

/** 按 objectKey 读取（不存在/路径非法统一 404） */
export async function readGuestChatMediaFile(objectKey: string): Promise<Buffer> {
  try {
    return await getGuestChatMediaStorage().getObject(objectKey);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    const name = (err as { name?: string } | undefined)?.name;
    if (code === "ENOENT" || name === "NoSuchKey" || name === "NotFound") {
      throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
    }
    throw err;
  }
}

/** 删除指定媒体对象（幂等） */
export async function deleteGuestChatMediaObjects(objectKeys: readonly string[]): Promise<void> {
  await getGuestChatMediaStorage().deleteObjects(objectKeys);
}

/** 清空本地临时图片目录（仅测试/运维手工调用；正常 sweep 按会话删除，不触碰活跃会话） */
export async function clearGuestChatMediaFiles(): Promise<void> {
  if (getGuestChatMediaStorage() && guestChatUploadDir()) {
    await rm(guestChatUploadDir(), { recursive: true, force: true });
  }
}