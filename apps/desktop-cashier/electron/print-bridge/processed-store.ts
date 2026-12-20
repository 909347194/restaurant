/**
 * 本机已处理任务缓存（按 taskNo 幂等）：
 * 云端重连补发只补 PENDING，但同店多客户端广播/重试场景仍可能收到重复下发；
 * 一旦本机已出纸（PRINTED）或已进入「结果未知」（UNKNOWN_AFTER_SEND），绝不二次出纸。
 *
 * 注意：FAILED_BEFORE_PRINT 不记入缓存——数据未交给打印机，云端回 PENDING 重试是安全的。
 */
export type ProcessedOutcome = "PRINTED" | "UNKNOWN_AFTER_SEND";

export interface ProcessedEntry {
  result: ProcessedOutcome;
  at: number;
}

export class ProcessedTaskCache {
  private readonly map = new Map<string, ProcessedEntry>();
  private readonly maxSize: number;
  private readonly persist?: (records: Record<string, ProcessedEntry>) => void;

  constructor(options: {
    maxSize?: number;
    initial?: Record<string, ProcessedEntry>;
    persist?: (records: Record<string, ProcessedEntry>) => void;
    now?: () => number;
  } = {}) {
    this.maxSize = options.maxSize ?? 1000;
    this.persist = options.persist;
    const now = options.now ?? Date.now;
    if (options.initial) {
      const entries = Object.entries(options.initial).sort((a, b) => a[1].at - b[1].at);
      for (const [taskNo, entry] of entries.slice(-this.maxSize)) {
        this.map.set(taskNo, { result: entry.result, at: entry.at || now() });
      }
    }
  }

  get(taskNo: string): ProcessedOutcome | null {
    return this.map.get(taskNo)?.result ?? null;
  }

  has(taskNo: string): boolean {
    return this.map.has(taskNo);
  }

  mark(taskNo: string, result: ProcessedOutcome, at: number = Date.now()): void {
    if (this.map.has(taskNo)) return;
    this.map.set(taskNo, { result, at });
    while (this.map.size > this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
    this.flush();
  }

  toJSON(): Record<string, ProcessedEntry> {
    return Object.fromEntries(this.map.entries());
  }

  get size(): number {
    return this.map.size;
  }

  private flush(): void {
    this.persist?.(this.toJSON());
  }
}
