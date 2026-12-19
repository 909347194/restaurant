/**
 * 打印任务 SENT 超时扫描：下发后超过 PRINT_ACK_TIMEOUT_MS 仍无回执 → UNKNOWN（终态，禁止自动重试）。
 *
 * 与 token-cleanup 同口径：一期用进程内 setInterval，unref 不阻止退出；
 * markStaleSentAsUnknown 内部按状态条件更新（where status='SENT'），多实例各跑一次不会互相破坏。
 * 数据量上来后换成 BullMQ repeatable job，单次执行单元保持不变。
 */
import { markStaleSentAsUnknown } from "../../modules/print/print.service.js";
import { pinoLogger } from "../middleware/logger.js";

/** 每 30 秒扫一次；回执超时默认 60 秒 */
const INTERVAL_MS = 30 * 1000;

let timer: NodeJS.Timeout | null = null;

/** 单次扫描：可独立调用与测试，返回转 UNKNOWN 的任务号 */
export async function runPrintTimeoutOnce(): Promise<string[]> {
  return markStaleSentAsUnknown();
}

export function startPrintJobs(): void {
  if (timer) return;
  timer = setInterval(() => {
    void runPrintTimeoutOnce().catch((err) => {
      pinoLogger.error({ err }, "scheduled print timeout scan failed");
    });
  }, INTERVAL_MS);
  timer.unref();
}

export function stopPrintJobs(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
