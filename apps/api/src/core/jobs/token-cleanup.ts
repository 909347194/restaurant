/**
 * 过期 refresh token 定时清理。
 *
 * 为什么用进程内 setInterval 而不是 BullMQ：
 * - 一期 Redis 只用于限流/会话的预留位，没实际接入队列；为一次性 DELETE 引入队列基础设施不划算；
 * - DELETE 是幂等操作，多实例各跑一次不会互相破坏，顶多多做几次空删；
 * - 定时器 unref，不阻止进程退出；server 关闭时显式 stop。
 *
 * 数据量上来或需要跨实例调度时，把 startTokenCleanup 换成 BullMQ 的 repeatable job 即可，
 * runTokenCleanupOnce 作为唯一执行单元保持不变。
 */
import { authRepo } from "../../modules/auth/auth.repo.js";
import { pinoLogger } from "../middleware/logger.js";

/** 每小时清理一次；启动先跑一次，处理停机期间堆积 */
const INTERVAL_MS = 60 * 60 * 1000;

let timer: NodeJS.Timeout | null = null;

/** 单次清理：可独立调用与测试，返回删除条数。 */
export async function runTokenCleanupOnce(now: Date = new Date()): Promise<number> {
  const removed = await authRepo.deleteExpired(now);
  pinoLogger.info({ removed }, "refresh token cleanup finished");
  return removed;
}

export function startTokenCleanup(): void {
  if (timer) return;
  void runTokenCleanupOnce().catch((err) => {
    pinoLogger.error({ err }, "initial refresh token cleanup failed");
  });
  timer = setInterval(() => {
    void runTokenCleanupOnce().catch((err) => {
      pinoLogger.error({ err }, "scheduled refresh token cleanup failed");
    });
  }, INTERVAL_MS);
  timer.unref();
}

export function stopTokenCleanup(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
