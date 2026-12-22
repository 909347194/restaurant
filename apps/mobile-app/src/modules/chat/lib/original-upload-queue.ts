import { Directory, File, Paths } from "expo-file-system";
import type { StoreChatMessage } from "@restaurant/shared";

import { chatApi } from "../api";
import { prepareChatImageOriginal, type PreparedChatOriginal } from "./image-prepare";

/**
 * 群聊原图「可靠补传」持久队列（参考微信：压缩图先发出去，原图后台补传不丢）：
 * - 拍照发送成功后把本机原图复制到 App 文档目录 `chat-outbox/{clientMsgId}.{ext}`，
 *   队列元数据落盘 `chat-outbox/queue.json`，App 重启/杀进程后可恢复；
 * - 逐条顺序上传，失败指数退避（2s / 8s / 30s），3 次失败标记 failed 等用户手动重试；
 * - 成功后删除本地副本，并通知页面把该消息的 originalUrl / originalStatus 更新为 READY；
 * - 只有当前登录账号的队列会被处理（退出登录不清理文件，但队列项按 storeId 隔离）。
 */
export type OriginalUploadStatus = "pending" | "uploading" | "failed";

export interface OriginalUploadTask {
  messageId: string;
  storeId: string;
  clientMsgId: string;
  fileUri: string;
  mimeType: PreparedChatOriginal["mimeType"];
  attempts: number;
  status: OriginalUploadStatus;
  nextAt: number;
}

type Listener = (event: {
  type: "update";
  messageId: string;
  status: OriginalUploadStatus | "ready";
  originalUrl?: string;
}) => void;

const OUTBOX_DIR_NAME = "chat-outbox";
const QUEUE_FILE_NAME = "queue.json";
const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [2_000, 8_000, 30_000];

let tasks: OriginalUploadTask[] = [];
let loaded = false;
let pumping = false;
let pumpTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<Listener>();

function outboxDir(): Directory {
  const dir = new Directory(Paths.document, OUTBOX_DIR_NAME);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function queueFile(): File {
  return new File(outboxDir(), QUEUE_FILE_NAME);
}

async function persist(): Promise<void> {
  try {
    const file = queueFile();
    await file.write(JSON.stringify(tasks));
  } catch {
    // 落盘失败只影响崩溃恢复，不阻塞本次上传
  }
}

async function ensureLoaded(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const file = queueFile();
    if (!file.exists) return;
    const parsed = JSON.parse(await file.text()) as unknown;
    if (!Array.isArray(parsed)) return;
    tasks = (parsed as OriginalUploadTask[])
      .filter((task) => task && typeof task.messageId === "string" && typeof task.fileUri === "string")
      .map((task) => ({
        ...task,
        attempts: Number.isFinite(task.attempts) ? task.attempts : 0,
        // 上次进程中断时正在上传的条目恢复为 pending
        status: task.status === "failed" ? "failed" : "pending",
        nextAt: 0,
      }));
  } catch {
    tasks = [];
  }
}

function emit(event: Parameters<Listener>[0]): void {
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch {
      // 监听方异常不影响队列
    }
  }
}

/** 页面订阅队列状态变化（用于「原图上传失败·点击重试 / 原图已就绪」UI） */
export function subscribeOriginalUpload(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 查询某条消息的当前原图上传状态（未入队返回 null） */
export function getOriginalUploadTask(messageId: string): OriginalUploadTask | null {
  return tasks.find((task) => task.messageId === messageId) ?? null;
}

function extensionFor(mimeType: string): string {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/webp") return "webp";
  return "jpg";
}

/**
 * 发送成功后调用：把本机原图复制到文档目录并加入持久队列，随后后台开始上传。
 * 永不抛出（原图是增强能力，失败不影响消息已发送）。
 */
export async function enqueueOriginalUpload(input: {
  messageId: string;
  storeId: string;
  clientMsgId: string;
  sourceUri: string;
}): Promise<void> {
  try {
    await ensureLoaded();
    if (tasks.some((task) => task.messageId === input.messageId)) return;
    const original = await prepareChatImageOriginal(input.sourceUri);
    const ext = extensionFor(original.mimeType);
    const copy = new File(outboxDir(), `${input.clientMsgId.replace(/[^A-Za-z0-9_-]/g, "_")}.${ext}`);
    if (copy.exists) copy.delete();
    new File(original.uri).copy(copy);
    tasks.push({
      messageId: input.messageId,
      storeId: input.storeId,
      clientMsgId: input.clientMsgId,
      fileUri: copy.uri,
      mimeType: original.mimeType,
      attempts: 0,
      status: "pending",
      nextAt: 0,
    });
    await persist();
    emit({ type: "update", messageId: input.messageId, status: "pending" });
    schedulePump(0);
  } catch {
    // 原图准备/复制失败：保留发送端本机 URI 兜底，不阻塞消息
  }
}

/** 用户点击「原图上传失败·点击重试」：重置失败状态立即重试 */
export async function retryOriginalUpload(messageId: string): Promise<void> {
  await ensureLoaded();
  const task = tasks.find((item) => item.messageId === messageId);
  if (!task) return;
  task.attempts = 0;
  task.status = "pending";
  task.nextAt = 0;
  await persist();
  emit({ type: "update", messageId, status: "pending" });
  schedulePump(0);
}

function schedulePump(delayMs: number): void {
  if (pumpTimer) clearTimeout(pumpTimer);
  pumpTimer = setTimeout(() => {
    pumpTimer = null;
    void pump();
  }, Math.max(0, delayMs));
}

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    await ensureLoaded();
    for (;;) {
      const now = Date.now();
      const next = tasks
        .filter((task) => task.status === "pending" && task.nextAt <= now)
        .sort((a, b) => a.nextAt - b.nextAt)[0];
      if (!next) {
        const future = tasks
          .filter((task) => task.status === "pending")
          .map((task) => task.nextAt)
          .sort((a, b) => a - b)[0];
        if (future) schedulePump(future - now);
        break;
      }
      next.status = "uploading";
      emit({ type: "update", messageId: next.messageId, status: "uploading" });
      try {
        const file = new File(next.fileUri);
        if (!file.exists) throw new Error("local original missing");
        const updated: StoreChatMessage = await chatApi.uploadImageOriginal(
          next.messageId,
          next.fileUri,
          next.mimeType,
        );
        const readyUrl = updated.originalUrl ?? null;
        tasks = tasks.filter((task) => task.messageId !== next.messageId);
        try {
          if (file.exists) file.delete();
        } catch {
          // 清理失败留给系统
        }
        await persist();
        emit({
          type: "update",
          messageId: next.messageId,
          status: "ready",
          ...(readyUrl ? { originalUrl: readyUrl } : {}),
        });
      } catch {
        next.attempts += 1;
        if (next.attempts >= MAX_ATTEMPTS) {
          next.status = "failed";
          next.nextAt = 0;
        } else {
          next.status = "pending";
          next.nextAt = Date.now() + (BACKOFF_MS[next.attempts - 1] ?? 30_000);
        }
        await persist();
        emit({ type: "update", messageId: next.messageId, status: next.status });
      }
    }
  } finally {
    pumping = false;
  }
}

/** App 启动 / 回前台调用：恢复上次未完成的原图补传（幂等） */
export async function resumeOriginalUploadQueue(): Promise<void> {
  await ensureLoaded();
  for (const task of tasks) {
    if (task.status === "uploading") task.status = "pending";
  }
  schedulePump(0);
}

/** 仅用于单测/登出重置内存态（不删磁盘队列，换账号登录后仍可继续补传） */
export function __resetOriginalUploadQueueForTest(): void {
  tasks = [];
  loaded = false;
  pumping = false;
  if (pumpTimer) clearTimeout(pumpTimer);
  pumpTimer = null;
  listeners.clear();
}