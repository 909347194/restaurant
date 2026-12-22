/**
 * 门店群图片本地存储（不引入对象存储依赖）：
 * - 上传：客户端先压缩成 JPEG 再以 Base64 提交；服务端校验 JPEG 魔数与大小后写盘，
 *   文件名用随机 UUID（不可枚举），返回相对 URL `/uploads/chat/<uuid>.jpg`；
 * - 保留期：文字/图片消息默认保留 90 天，由 `chat-retention` 定时任务删除过期 DB 行与对应文件；
 * - 语音对讲不走这里（不落盘、不落库）。
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { ERROR_CODES } from "@restaurant/shared";
import { env } from "../../core/config/env.js";
import { BusinessError } from "../../core/errors/business.error.js";

export const CHAT_IMAGE_URL_PREFIX = "/uploads/chat/";
/** 单张图片解码后字节上限（与 shared 的 Base64 上限配套，留出编码膨胀余量） */
const MAX_IMAGE_BYTES = 1_500_000;
/** 原图字节上限（与路由 express.raw limit 20mb 配套，手机原图通常 2~8MB） */
export const MAX_ORIGINAL_IMAGE_BYTES = 20_000_000;
const MIN_IMAGE_BYTES = 128;

export type OriginalImageExt = "jpg" | "png" | "webp";
export interface DecodedOriginalImage {
  buffer: Buffer;
  ext: OriginalImageExt;
  contentType: string;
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

/** 写盘并返回可访问的相对 URL；调用方在 DB 写入失败/幂等冲突时负责删除文件 */
export async function saveChatImageBuffer(
  buffer: Buffer,
): Promise<{ url: string; fileName: string; filePath: string }> {
  const dir = chatUploadDir();
  await mkdir(dir, { recursive: true });
  const fileName = `${randomUUID()}.jpg`;
  const filePath = path.join(dir, fileName);
  await writeFile(filePath, buffer, { flag: "wx" });
  return { url: `${CHAT_IMAGE_URL_PREFIX}${fileName}`, fileName, filePath };
}

/** 写盘原图（文件名 `<uuid>-orig.<ext>`，与压缩图共用目录与随机 UUID 不可枚举访问口径） */
export async function saveChatOriginalBuffer(
  buffer: Buffer,
  ext: OriginalImageExt,
): Promise<{ url: string; fileName: string; filePath: string }> {
  const dir = chatUploadDir();
  await mkdir(dir, { recursive: true });
  const fileName = `${randomUUID()}-orig.${ext}`;
  const filePath = path.join(dir, fileName);
  await writeFile(filePath, buffer, { flag: "wx" });
  return { url: `${CHAT_IMAGE_URL_PREFIX}${fileName}`, fileName, filePath };
}

/** 根据数据库里的相对 URL 删除图片文件（压缩图 / 原图）；非法路径/不存在都静默忽略（清理是幂等的） */
export async function deleteChatImageByUrl(url: string | null | undefined): Promise<boolean> {
  if (!url || !url.startsWith(CHAT_IMAGE_URL_PREFIX)) return false;
  const fileName = url.slice(CHAT_IMAGE_URL_PREFIX.length);
  // 只允许我们自己生成的 `<uuid>.jpg` / `<uuid>-orig.<jpg|png|webp>`，杜绝 ../ 路径穿越
  if (!/^[0-9a-fA-F-]{36}(?:-orig)?\.(?:jpg|png|webp)$/.test(fileName)) return false;
  try {
    await unlink(path.join(chatUploadDir(), fileName));
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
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