/**
 * 顾客接待聊天媒体存储抽象：
 * - local：本地 uploads/guest-chat（开发/单机，路径安全校验，防目录穿越）；
 * - s3：S3/MinIO 私有桶（生产，对象不公开，只能经鉴权接口读取）。
 * 业务只依赖 MediaStorage 接口；不直接拼文件路径。
 */
import { mkdir, readFile, rm, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { env } from "../../core/config/env.js";

export interface MediaStorage {
  putObject(objectKey: string, buffer: Buffer, contentType: string): Promise<void>;
  getObject(objectKey: string): Promise<Buffer>;
  deleteObjects(objectKeys: readonly string[]): Promise<void>;
  /** 可用空间比例 0..1；对象存储返回 null（不做本地磁盘水位判断） */
  freeSpaceRatio(): Promise<number | null>;
}

export class LocalMediaStorage implements MediaStorage {
  constructor(private readonly root: string) {}

  private resolveSafe(objectKey: string): string | null {
    const resolved = path.resolve(this.root, objectKey);
    if (!resolved.startsWith(`${this.root}${path.sep}`)) return null;
    return resolved;
  }

  async putObject(objectKey: string, buffer: Buffer, _contentType: string): Promise<void> {
    const target = this.resolveSafe(objectKey);
    if (!target) throw new Error("invalid media object key");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, buffer, { flag: "wx" });
  }

  async getObject(objectKey: string): Promise<Buffer> {
    const target = this.resolveSafe(objectKey);
    if (!target) throw new Error("invalid media object key");
    return readFile(target);
  }

  async deleteObjects(objectKeys: readonly string[]): Promise<void> {
    await Promise.all(
      objectKeys.map(async (objectKey) => {
        const target = this.resolveSafe(objectKey);
        if (!target) return;
        try {
          await rm(target, { force: true });
        } catch {
          // 文件已不存在或权限异常：交给下一轮清理
        }
      }),
    );
  }

  async freeSpaceRatio(): Promise<number | null> {
    try {
      await mkdir(this.root, { recursive: true });
      const stats = await statfs(this.root);
      const free = Number(stats.bavail) * Number(stats.bsize);
      const total = Number(stats.blocks) * Number(stats.bsize);
      if (!Number.isFinite(free) || !Number.isFinite(total) || total <= 0) return null;
      return free / total;
    } catch {
      return null;
    }
  }
}

export class S3MediaStorage implements MediaStorage {
  private readonly client: S3Client;

  constructor(private readonly bucket: string) {
    if (!bucket) throw new Error("MEDIA_S3_BUCKET is required when MEDIA_STORAGE_DRIVER=s3");
    this.client = new S3Client({
      region: env.MEDIA_S3_REGION,
      endpoint: env.MEDIA_S3_ENDPOINT,
      forcePathStyle: env.MEDIA_S3_FORCE_PATH_STYLE,
      credentials:
        env.MEDIA_S3_ACCESS_KEY_ID && env.MEDIA_S3_SECRET_ACCESS_KEY
          ? {
              accessKeyId: env.MEDIA_S3_ACCESS_KEY_ID,
              secretAccessKey: env.MEDIA_S3_SECRET_ACCESS_KEY,
            }
          : undefined,
    });
  }

  async putObject(objectKey: string, buffer: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
        Body: buffer,
        ContentType: contentType,
      }),
    );
  }

  async getObject(objectKey: string): Promise<Buffer> {
    const result = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: objectKey }),
    );
    if (!result.Body) throw new Error("media object not found");
    return Buffer.from(await result.Body.transformToByteArray());
  }

  async deleteObjects(objectKeys: readonly string[]): Promise<void> {
    if (objectKeys.length === 0) return;
    for (let i = 0; i < objectKeys.length; i += 1000) {
      await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: objectKeys.slice(i, i + 1000).map((Key) => ({ Key })) },
        }),
      );
    }
  }

  async freeSpaceRatio(): Promise<number | null> {
    return null;
  }
}

export function guestChatUploadDir(): string {
  return env.GUEST_CHAT_UPLOAD_DIR
    ? path.resolve(env.GUEST_CHAT_UPLOAD_DIR)
    : path.resolve(process.cwd(), "uploads/guest-chat");
}

let storage: MediaStorage | null = null;

export function getGuestChatMediaStorage(): MediaStorage {
  if (storage) return storage;
  if (env.MEDIA_STORAGE_DRIVER === "s3") {
    storage = new S3MediaStorage(env.MEDIA_S3_BUCKET ?? "");
  } else {
    storage = new LocalMediaStorage(guestChatUploadDir());
  }
  return storage;
}

/** 仅测试：切换/重置存储驱动（例如注入内存/临时目录） */
export function __setGuestChatMediaStorageForTest(next: MediaStorage | null): void {
  storage = next;
}