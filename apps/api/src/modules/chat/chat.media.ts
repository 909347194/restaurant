/**
 * 门店群图片本地存储与访问签名：
 * - 上传：图片以流式写入 uploads/chat（压缩图 JPEG ≤1.5MB；原图 ≤20MB JPEG/PNG/WebP），不再整包 express.raw；
 *   旧 Base64 压缩图接口保留过渡；
 * - 访问：/uploads/chat 不再公开静态目录；所有 URL 由服务端用 HMAC-SHA256 签名（exp + sig，默认 10 分钟），
 *   客户端拿到的 imageUrl / originalUrl 均为短时签名地址，过期/篡改返回 403；
 * - 保留期：文字/图片消息默认保留 90 天，由 `chat-retention` 定时任务删除过期 DB 行与对应文件；
 * - 语音对讲不走这里（不落盘、不落库）。
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, open, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { ERROR_CODES } from "@restaurant/shared";
import { env } from "../../core/config/env.js";
import { BusinessError } from "../../core/errors/business.error.js";

export const CHAT_IMAGE_URL_PREFIX = "/uploads/chat/";
/** 单张压缩图字节上限（与客户端压缩口径配套） */
const MAX_IMAGE_BYTES = 1_500_000;
/** 原图字节上限（手机原图通常 2~8MB） */
export const MAX_ORIGINAL_IMAGE_BYTES = 20_000_000;
const MIN_IMAGE_BYTES = 128;
const CHAT_MEDIA_FILE_RE = /^[0-9a-fA-F-]{36}(?:-orig)?\.(?:jpg|png|webp)$/;

export type OriginalImageExt = "jpg" | "png" | "webp";
export interface DecodedOriginalImage {
  buffer: Buffer;
  ext: OriginalImageExt;
  contentType: string;
}

export interface SavedChatImage {
  url: string;
  fileName: string;
  filePath: string;
}

/** 上传根目录：显式 CHAT_UPLOAD_DIR 优先；缺省为 API 进程工作目录下 uploads/chat */
export function chatUploadDir(): string {
  return env.CHAT_UPLOAD_DIR
    ? path.resolve(env.CHAT_UPLOAD_DIR)
    : path.resolve(process.cwd(), "uploads/chat");
}

/** 校验并解码客户端提交的 JPEG Base64（只接受 JPEG，防止 SVG/HTML 伪装成图片上传） */
export function decodeChatImageBase64(base64: string): Buffer {
  let buffer: Buffer;
  try {
    buffer = Buffer.from(base64, "base64");
  } catch {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "图片数据无效", 400);
  }
  if (
    buffer.length < MIN_IMAGE_BYTES ||
    buffer.length > MAX_IMAGE_BYTES ||
    buffer[0] !== 0xff ||
    buffer[1] !== 0xd8 ||
    buffer[2] !== 0xff
  ) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "仅支持 JPEG 图片，请重新拍照后发送", 400);
  }
  return buffer;
}

/** 根据文件头识别原图格式（只接受 JPEG/PNG/WebP，拒绝 SVG/HTML 等伪装文件） */
export function detectOriginalImageFormat(buffer: Buffer): OriginalImageExt | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpg";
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
    return "png";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

/** 校验原图二进制（大小 + 魔数），返回可落盘的 Buffer 与扩展名/Content-Type */
export function decodeChatOriginalImage(raw: unknown): DecodedOriginalImage {
  if (!Buffer.isBuffer(raw)) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "原图数据无效", 400);
  }
  if (raw.length < MIN_IMAGE_BYTES || raw.length > MAX_ORIGINAL_IMAGE_BYTES) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "原图大小不合法", 400);
  }
  const ext = detectOriginalImageFormat(raw);
  if (!ext) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "仅支持 JPEG/PNG/WebP 原图，请重新拍照后发送",
      400,
    );
  }
  const contentType = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
  return { buffer: raw, ext, contentType };
}

/** 写盘并返回相对 URL；调用方在 DB 写入失败/幂等冲突时负责删除文件 */
export async function saveChatImageBuffer(buffer: Buffer): Promise<SavedChatImage> {
  const dir = chatUploadDir();
  await mkdir(dir, { recursive: true });
  const fileName = `${randomUUID()}.jpg`;
  const filePath = path.join(dir, fileName);
  await writeFile(filePath, buffer, { flag: "wx" });
  return { url: `${CHAT_IMAGE_URL_PREFIX}${fileName}`, fileName, filePath };
}

/** 写盘原图（文件名 `<uuid>-orig.<ext>`） */
export async function saveChatOriginalBuffer(
  buffer: Buffer,
  ext: OriginalImageExt,
): Promise<SavedChatImage> {
  const dir = chatUploadDir();
  await mkdir(dir, { recursive: true });
  const fileName = `${randomUUID()}-orig.${ext}`;
  const filePath = path.join(dir, fileName);
  await writeFile(filePath, buffer, { flag: "wx" });
  return { url: `${CHAT_IMAGE_URL_PREFIX}${fileName}`, fileName, filePath };
}

function drainQuietly(stream: Readable): void {
  try {
    stream.resume();
  } catch {
    // 忽略 drain 错误
  }
}

/**
 * 流式保存压缩图（仅 JPEG）：边读边写临时文件，首块校验魔数、全程限制 1.5MB，
 * 完成后原子重命名为 `<uuid>.jpg`；失败清理临时文件。
 */
export async function saveChatImageStream(stream: Readable): Promise<SavedChatImage> {
  const dir = chatUploadDir();
  await mkdir(dir, { recursive: true });
  const id = randomUUID();
  const fileName = `${id}.jpg`;
  const tempPath = path.join(dir, `.${id}.part`);
  const filePath = path.join(dir, fileName);
  const handle = await open(tempPath, "wx");
  let total = 0;
  let head = Buffer.alloc(0);
  try {
    for await (const rawChunk of stream) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      total += chunk.length;
      if (total > MAX_IMAGE_BYTES) {
        drainQuietly(stream);
        throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "图片过大，请压缩后重试", 400);
      }
      if (head.length < 16) {
        head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)]);
        if (head.length >= 3 && !(head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)) {
          drainQuietly(stream);
          throw new BusinessError(
            ERROR_CODES.VALIDATION_FAILED,
            "仅支持 JPEG 图片，请重新拍照后发送",
            400,
          );
        }
      }
      await handle.write(chunk);
    }
    if (total < MIN_IMAGE_BYTES) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "仅支持 JPEG 图片，请重新拍照后发送", 400);
    }
    await handle.close();
    await rename(tempPath, filePath);
    return { url: `${CHAT_IMAGE_URL_PREFIX}${fileName}`, fileName, filePath };
  } catch (err) {
    await handle.close().catch(() => {});
    await rm(tempPath, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * 流式保存原图（JPEG/PNG/WebP）：边读边写临时文件，限制 20MB，按头部魔数确定扩展名，
 * 完成后原子重命名为 `<uuid>-orig.<ext>`；失败清理临时文件。
 */
export async function saveChatOriginalStream(stream: Readable): Promise<SavedChatImage> {
  const dir = chatUploadDir();
  await mkdir(dir, { recursive: true });
  const id = randomUUID();
  const tempPath = path.join(dir, `.${id}-orig.part`);
  const handle = await open(tempPath, "wx");
  let total = 0;
  let head = Buffer.alloc(0);
  let detectedExt: OriginalImageExt | null = null;
  try {
    for await (const rawChunk of stream) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      total += chunk.length;
      if (total > MAX_ORIGINAL_IMAGE_BYTES) {
        drainQuietly(stream);
        throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "原图大小不合法", 400);
      }
      if (head.length < 16) {
        head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)]);
        if (!detectedExt && head.length >= 12) {
          detectedExt = detectOriginalImageFormat(head);
          if (!detectedExt) {
            drainQuietly(stream);
            throw new BusinessError(
              ERROR_CODES.VALIDATION_FAILED,
              "仅支持 JPEG/PNG/WebP 原图，请重新拍照后发送",
              400,
            );
          }
        }
      }
      await handle.write(chunk);
    }
    if (total < MIN_IMAGE_BYTES) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "原图大小不合法", 400);
    }
    detectedExt = detectedExt ?? detectOriginalImageFormat(head);
    if (!detectedExt) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        "仅支持 JPEG/PNG/WebP 原图，请重新拍照后发送",
        400,
      );
    }
    const fileName = `${id}-orig.${detectedExt}`;
    const filePath = path.join(dir, fileName);
    await handle.close();
    await rename(tempPath, filePath);
    return { url: `${CHAT_IMAGE_URL_PREFIX}${fileName}`, fileName, filePath };
  } catch (err) {
    await handle.close().catch(() => {});
    await rm(tempPath, { force: true }).catch(() => {});
    throw err;
  }
}

/** 按数据库里的相对 URL 删除图片文件（压缩图 / 原图）；非法路径/不存在都静默忽略（幂等） */
export async function deleteChatImageByUrl(url: string | null | undefined): Promise<boolean> {
  const clean = (url ?? "").split(/[?#]/)[0] ?? "";
  if (!clean.startsWith(CHAT_IMAGE_URL_PREFIX)) return false;
  const fileName = clean.slice(CHAT_IMAGE_URL_PREFIX.length);
  if (!CHAT_MEDIA_FILE_RE.test(fileName)) return false;
  try {
    await unlink(path.join(chatUploadDir(), fileName));
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

// ============================== 短时签名 URL ==============================

function mediaSignature(fileName: string, expSeconds: number): string {
  return createHmac("sha256", env.STORE_CHAT_MEDIA_SIGN_SECRET)
    .update(`${fileName}:${expSeconds}`)
    .digest("base64url");
}

/**
 * 把数据库里的相对路径 `/uploads/chat/<file>` 转成短时签名 URL：
 * `/uploads/chat/<file>?exp=<unix秒>&sig=<HMAC>`；已是签名/非本前缀 URL 原样返回。
 */
export function signChatMediaUrl(
  url: string | null | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (!url) return null;
  const clean = url.split(/[?#]/)[0] ?? "";
  if (!clean.startsWith(CHAT_IMAGE_URL_PREFIX)) return url;
  const fileName = clean.slice(CHAT_IMAGE_URL_PREFIX.length);
  if (!CHAT_MEDIA_FILE_RE.test(fileName)) return null;
  const exp = Math.floor(nowMs / 1000) + env.STORE_CHAT_MEDIA_SIGN_TTL_SECONDS;
  const sig = mediaSignature(fileName, exp);
  return `${CHAT_IMAGE_URL_PREFIX}${fileName}?exp=${exp}&sig=${sig}`;
}

/** 校验签名 URL 的文件名 / 过期时间 / HMAC（常量时间比较） */
export function verifyChatMediaSignature(
  fileName: string,
  expRaw: unknown,
  sigRaw: unknown,
  nowMs: number = Date.now(),
): boolean {
  if (!CHAT_MEDIA_FILE_RE.test(fileName)) return false;
  if (typeof expRaw !== "string" || typeof sigRaw !== "string") return false;
  if (!/^\d{1,12}$/.test(expRaw)) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp * 1000 < nowMs) return false;
  const expected = mediaSignature(fileName, exp);
  const actualBuf = Buffer.from(sigRaw);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

/** 已校验文件名的安全路径（仅 `<uuid>.jpg|png|webp` 或 `<uuid>-orig.*`） */
export function chatMediaFilePathIfValid(fileName: string): string | null {
  if (!CHAT_MEDIA_FILE_RE.test(fileName)) return null;
  return path.join(chatUploadDir(), fileName);
}

export function chatMediaContentType(fileName: string): string {
  if (fileName.endsWith(".png")) return "image/png";
  if (fileName.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

/**
 * 兜底清理孤儿图片文件：修改时间早于 cutoff 的 jpg 一并删除。
 * 正常路径由 `runChatRetentionOnce` 按被删 DB 行的 imageUrl 精确删；这里覆盖写盘后进程崩溃等残留。
 */
export async function cleanupOrphanChatImages(cutoff: Date): Promise<number> {
  const dir = chatUploadDir();
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw err;
  }
  let removed = 0;
  for (const entry of entries) {
    if (!/\.(?:jpg|png|webp)$/i.test(entry)) continue;
    const filePath = path.join(dir, entry);
    try {
      const info = await stat(filePath);
      if (!info.isFile() || info.mtimeMs >= cutoff.getTime()) continue;
      await unlink(filePath);
      removed += 1;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
  }
  return removed;
}