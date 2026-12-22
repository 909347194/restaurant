/**
 * 门店群聊天记录保留期清理（文字 + 图片；语音对讲从不落库，不在清理范围）。
 *
 * 规则：默认保留最近 90 天（≈一个季度，可由 STORE_CHAT_RETENTION_DAYS 调整）；
 * 启动时先清一次（处理停机期间堆积），之后每 24 小时滚动清理，保证不会长期留存过期聊天：
 * - 删除 created_at 早于保留期下界的 store_chat_messages 行；
 * - 同步删除这些行引用的本地图片文件；
 * - 兜底清理上传目录中修改时间早于下界的孤儿 jpg（写盘后崩溃残留）。
 *
 * 与 token-cleanup / session-idle 同口径：进程内 setInterval + unref，server 关闭时 stop。
 * 清理是幂等的，多实例同时跑不会互相破坏。
 */
import { pinoLogger } from "../middleware/logger.js";
import {
  cleanupOrphanChatImages,
  deleteChatImageByUrl,
} from "../../modules/chat/chat.media.js";
import { chatRepo } from "../../modules/chat/chat.repo.js";
import { chatRetentionCutoff } from "../../modules/chat/chat.service.js";

/** 每日滚动清理一次（保留窗口 90 天，避免只在季度末清理导致最长滞留近 6 个月） */
const INTERVAL_MS = 24 * 60 * 60 * 1000;

let timer: NodeJS.Timeout | null = null;

/** 单次清理：可独立调用与测试，返回删除的消息条数。 */
export async function runChatRetentionOnce(now: Date = new Date()): Promise<number> {
  const cutoff = chatRetentionCutoff(now);
  const { removed, imageUrls } = await chatRepo.deleteOlderThan(cutoff);
  let filesRemoved = 0;
  for (const url of imageUrls) {
    if (await deleteChatImageByUrl(url)) filesRemoved += 1;
  }
  filesRemoved += await cleanupOrphanChatImages(cutoff);
  if (removed > 0 || filesRemoved > 0) {
    pinoLogger.info(
      { removed, filesRemoved, cutoff: cutoff.toISOString() },
      "store chat retention cleanup finished",
    );
  }
  return removed;
}

export function startChatRetention(): void {
  if (timer) return;
  void runChatRetentionOnce().catch((err) => {
    pinoLogger.error({ err }, "initial store chat retention cleanup failed");
  });
  timer = setInterval(() => {
    void runChatRetentionOnce().catch((err) => {
      pinoLogger.error({ err }, "scheduled store chat retention cleanup failed");
    });
  }, INTERVAL_MS);
  timer.unref();
}

export function stopChatRetention(): void {
  if (timer) clearInterval(timer);
  timer = null;
}