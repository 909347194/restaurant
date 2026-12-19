/**
 * 幽灵会话定时释放：开台超过 30 分钟且无任何有效（未取消）订单的 OPEN 会话 → ABANDONED 释放桌台。
 *
 * 与 token-cleanup / print-timeout 同口径：一期用进程内 setInterval（unref 不阻止退出），
 * 单次执行单元（abandonIdleTableSessions）幂等，多实例各跑一次不会互相破坏。
 * 数据量或跨实例调度需求上来后，换成 BullMQ repeatable job，执行单元保持不变。
 */
import { abandonIdleTableSessions } from "../../modules/session/table-session.index.js";
import { pinoLogger } from "../middleware/logger.js";

/** 每 5 分钟扫一次；阈值由 TABLE_SESSION_IDLE_TIMEOUT_MINUTES（30 分钟）决定 */
const INTERVAL_MS = 5 * 60 * 1000;

let timer: NodeJS.Timeout | null = null;

/** 单次扫描：可独立调用与测试，返回释放的会话数 */
export async function runSessionIdleOnce(now: Date = new Date()): Promise<number> {
  return abandonIdleTableSessions(now);
}

export function startSessionIdle(): void {
  if (timer) return;
  timer = setInterval(() => {
    void runSessionIdleOnce().catch((err) => {
      pinoLogger.error({ err }, "scheduled table session idle scan failed");
    });
  }, INTERVAL_MS);
  timer.unref();
}

export function stopSessionIdle(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
