/**
 * 打印任务消费循环（纯逻辑，不依赖 Electron，可单测）：
 * 收推送 / 补拉 → 幂等去重 → driver 静默打印 → ACK 回执；
 * 可恢复错误（缺纸/掉线/开盖/超时）按指数退避重试，有上限；非可恢复错误直接 FAILED。
 */
import {
  PRINT_RETRY_POLICY,
  printJobSchema,
  type AckPrintJobInput,
  type PrintJob,
} from "@restaurant/shared";
import { toDriverError, type PrintDriver, type PrintDriverError } from "./types";
import type { PrintedKeyStore } from "./idempotency";

export interface JobConsumerDeps {
  driver: PrintDriver;
  /** 回执给云端（HTTP + Socket 双通道由上层组合）；失败不抛出，避免阻塞队列 */
  ack: (jobId: string, input: AckPrintJobInput) => Promise<void>;
  printedKeys: PrintedKeyStore;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onStatus?: (snapshot: ConsumerSnapshot) => void;
  onJobFinished?: (event: JobFinishedEvent) => void;
}

export interface ConsumerSnapshot {
  pending: number;
  printed: number;
  failed: number;
  dead: number;
  lastError: string | null;
  lastJobAt: number | null;
}

export interface JobFinishedEvent {
  job: PrintJob;
  outcome: "PRINTED" | "FAILED" | "DEAD";
  error?: PrintDriverError;
}

/** 指数退避：base * 2^(attempt-1)，封顶 maxDelayMs */
export function backoffDelay(
  attempt: number,
  baseDelayMs: number = PRINT_RETRY_POLICY.baseDelayMs,
  maxDelayMs: number = PRINT_RETRY_POLICY.maxDelayMs,
): number {
  const exp = Math.max(0, attempt - 1);
  return Math.min(maxDelayMs, baseDelayMs * 2 ** exp);
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export class PrintJobConsumer {
  private readonly deps: JobConsumerDeps;
  private readonly queue: PrintJob[] = [];
  private readonly queuedIds = new Set<string>();
  private draining: Promise<void> | null = null;
  private readonly stats = {
    printed: 0,
    failed: 0,
    dead: 0,
    lastError: null as string | null,
    lastJobAt: null as number | null,
  };

  constructor(deps: JobConsumerDeps) {
    this.deps = deps;
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  snapshot(): ConsumerSnapshot {
    return { pending: this.queue.length, ...this.stats };
  }

  /**
   * 入队：按任务 ID 去重；已打印过的幂等键直接回执 PRINTED，不重复出纸。
   * 返回是否真正进入待打印队列。
   */
  enqueue(raw: PrintJob): boolean {
    const parsed = printJobSchema.safeParse(raw);
    if (!parsed.success) {
      this.stats.lastError = `打印任务格式不合法：${parsed.error.issues[0]?.message ?? "未知错误"}`;
      this.emit();
      return false;
    }
    const job = parsed.data;
    if (this.queuedIds.has(job.id)) return false;
    if (this.deps.printedKeys.has(job.idemKey)) {
      void this.safeAck(job.id, { status: "PRINTED" });
      return false;
    }
    this.queue.push(job);
    this.queuedIds.add(job.id);
    this.emit();
    return true;
  }

  /** 串行消费队列（同一时刻只有一台打印机，顺序出纸） */
  async drain(): Promise<void> {
    if (this.draining) return this.draining;
    this.draining = (async () => {
      while (this.queue.length > 0) {
        const job = this.queue.shift();
        if (!job) break;
        try {
          await this.process(job);
        } finally {
          this.queuedIds.delete(job.id);
        }
      }
    })().finally(() => {
      this.draining = null;
    });
    return this.draining;
  }

  private async process(job: PrintJob): Promise<void> {
    const maxAttempts = this.deps.maxAttempts ?? PRINT_RETRY_POLICY.maxAttempts;
    const baseDelay = this.deps.baseDelayMs ?? PRINT_RETRY_POLICY.baseDelayMs;
    const maxDelay = this.deps.maxDelayMs ?? PRINT_RETRY_POLICY.maxDelayMs;
    const now = this.deps.now ?? Date.now;
    const sleep = this.deps.sleep ?? defaultSleep;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.deps.driver.print(job.payload);
        this.deps.printedKeys.add(job.idemKey);
        this.stats.printed += 1;
        this.stats.lastJobAt = now();
        this.stats.lastError = null;
        await this.safeAck(job.id, { status: "PRINTED" });
        this.emit();
        this.deps.onJobFinished?.({ job, outcome: "PRINTED" });
        return;
      } catch (err) {
        const driverError = toDriverError(err);
        this.stats.lastError = driverError.message;
        const exhausted = attempt >= maxAttempts;
        const final = !driverError.recoverable || exhausted;
        await this.safeAck(job.id, {
          status: "FAILED",
          errorCode: driverError.code,
          errorMessage: driverError.message,
        });

        if (final) {
          const outcome = driverError.recoverable ? "DEAD" : "FAILED";
          if (outcome === "DEAD") this.stats.dead += 1;
          else this.stats.failed += 1;
          this.stats.lastJobAt = now();
          this.emit();
          this.deps.onJobFinished?.({ job, outcome, error: driverError });
          return;
        }

        this.emit();
        this.deps.onJobFinished?.({ job, outcome: "FAILED", error: driverError });
        await sleep(backoffDelay(attempt, baseDelay, maxDelay));
      }
    }
  }

  private async safeAck(jobId: string, input: AckPrintJobInput): Promise<void> {
    try {
      await this.deps.ack(jobId, input);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.stats.lastError = `回执上报失败：${message}`;
      this.emit();
    }
  }

  private emit(): void {
    this.deps.onStatus?.(this.snapshot());
  }
}
