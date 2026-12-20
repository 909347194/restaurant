/**
 * 打印任务消费循环（纯逻辑，不依赖 Electron，可单测）：
 * 收下发 → 本机幂等去重 → 模板渲染 → 驱动静默打印 → 回执云端。
 *
 * 回执严格对应后端 L2/L3 语义：
 * - 数据交给打印机之前失败（未绑定/模板未知/连接失败/缺纸/开盖）→ FAILED_BEFORE_PRINT，云端回 PENDING 自动重试；
 * - 数据已写出但拿不到出纸确认 → UNKNOWN_AFTER_SEND，云端转 UNKNOWN，禁止自动重试，待人工确认补打；
 * - 拿到出纸成功 → PRINTED。
 */
import {
  PRINT_ACK_RESULT,
  printDispatchPayloadSchema,
  type PrintAckResult,
  type PrintDispatchPayload,
} from "@ipc/print-contract";
import { renderTemplate, TemplateError } from "./templates";
import { toDriverError, type PrintDriver } from "./types";
import type { ProcessedTaskCache } from "./processed-store";

export interface PrintTaskEvent {
  taskNo: string;
  printerCode: string;
  templateId: string;
  kind: string;
  result: PrintAckResult;
  reason: string | null;
  at: number;
}

export interface ResolvedDriver {
  driver: PrintDriver;
  paperWidth: 58 | 80;
}

export interface TaskConsumerDeps {
  /** 按云端打印机编码找本机绑定；未绑定返回 null */
  resolveDriver: (printerCode: string) => ResolvedDriver | null;
  /** 回执云端（Socket ack）；失败不抛出，避免阻塞队列 */
  ack: (taskNo: string, result: PrintAckResult, reason?: string) => Promise<void>;
  processed: ProcessedTaskCache;
  now?: () => number;
  onEvent?: (event: PrintTaskEvent) => void;
  /** 发出前失败已回执，云端会回 PENDING；上层据此重新注册拉取重试 */
  onRetryableFailure?: (taskNo: string) => void;
  onPendingChange?: (pending: number) => void;
}

export class PrintTaskConsumer {
  private readonly deps: TaskConsumerDeps;
  private readonly queue: PrintDispatchPayload[] = [];
  private readonly queued = new Set<string>();
  private draining: Promise<void> | null = null;

  constructor(deps: TaskConsumerDeps) {
    this.deps = deps;
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  /**
   * 入队（按 taskNo 去重）。本机已处理过的任务不二次出纸，只补发一次回执：
   * - 已 PRINTED → 回 PRINTED（云端终态幂等）；
   * - 已 UNKNOWN_AFTER_SEND → 回 UNKNOWN_AFTER_SEND（防止被当作新任务重打）。
   */
  enqueue(raw: unknown): boolean {
    const parsed = printDispatchPayloadSchema.safeParse(raw);
    if (!parsed.success) return false;
    const payload = parsed.data;
    if (this.queued.has(payload.taskNo)) return false;

    const previous = this.deps.processed.get(payload.taskNo);
    if (previous) {
      void this.safeAck(payload.taskNo, previous, "本机已处理过该任务，重发回执");
      return false;
    }

    this.queue.push(payload);
    this.queued.add(payload.taskNo);
    this.deps.onPendingChange?.(this.queue.length);
    return true;
  }

  /** 串行消费：同一时刻只驱动一台打印机，保证出纸顺序与队列一致 */
  async drain(): Promise<void> {
    if (this.draining) return this.draining;
    this.draining = (async () => {
      while (this.queue.length > 0) {
        const payload = this.queue.shift();
        if (!payload) break;
        try {
          await this.process(payload);
        } finally {
          this.queued.delete(payload.taskNo);
          this.deps.onPendingChange?.(this.queue.length);
        }
      }
    })().finally(() => {
      this.draining = null;
    });
    return this.draining;
  }

  private async process(payload: PrintDispatchPayload): Promise<void> {
    const now = this.deps.now ?? Date.now;
    const target = this.deps.resolveDriver(payload.printerCode);
    if (!target) {
      await this.failBeforePrint(payload, `本机未绑定打印机 ${payload.printerCode}`, now());
      return;
    }

    let document;
    try {
      document = renderTemplate(payload.templateId, payload.data, target.paperWidth);
    } catch (err) {
      const reason = err instanceof TemplateError ? err.message : "打印模板渲染失败";
      await this.failBeforePrint(payload, reason, now());
      return;
    }

    try {
      await target.driver.print(document);
    } catch (err) {
      const driverError = toDriverError(err);
      if (driverError.stage === "after-send") {
        // 数据已写出但无出纸确认：禁止重试，标记结果未知交人工
        this.deps.processed.mark(payload.taskNo, PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND, now());
        await this.safeAck(payload.taskNo, PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND, driverError.message);
        this.deps.onEvent?.({
          taskNo: payload.taskNo,
          printerCode: payload.printerCode,
          templateId: payload.templateId,
          kind: payload.kind,
          result: PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND,
          reason: driverError.message,
          at: now(),
        });
        return;
      }
      await this.failBeforePrint(payload, driverError.message, now());
      return;
    }

    this.deps.processed.mark(payload.taskNo, PRINT_ACK_RESULT.PRINTED, now());
    await this.safeAck(payload.taskNo, PRINT_ACK_RESULT.PRINTED);
    this.deps.onEvent?.({
      taskNo: payload.taskNo,
      printerCode: payload.printerCode,
      templateId: payload.templateId,
      kind: payload.kind,
      result: PRINT_ACK_RESULT.PRINTED,
      reason: null,
      at: now(),
    });
  }

  private async failBeforePrint(payload: PrintDispatchPayload, reason: string, at: number): Promise<void> {
    await this.safeAck(payload.taskNo, PRINT_ACK_RESULT.FAILED_BEFORE_PRINT, reason);
    this.deps.onEvent?.({
      taskNo: payload.taskNo,
      printerCode: payload.printerCode,
      templateId: payload.templateId,
      kind: payload.kind,
      result: PRINT_ACK_RESULT.FAILED_BEFORE_PRINT,
      reason,
      at,
    });
    this.deps.onRetryableFailure?.(payload.taskNo);
  }

  private async safeAck(taskNo: string, result: PrintAckResult, reason?: string): Promise<void> {
    try {
      await this.deps.ack(taskNo, result, reason);
    } catch {
      // 回执失败不抛出：已打印任务由本机 processed 缓存兜底，未打印任务由云端超时扫描转 UNKNOWN
    }
  }
}
