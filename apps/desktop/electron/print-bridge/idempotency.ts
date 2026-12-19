/**
 * 本地幂等缓存：记住已打印成功的 idemKey。
 * 场景：打印成功但 ACK 回执因断网失败 → 重连补拉同一任务时不重复出纸。
 * 服务端 print_jobs 的幂等键是最终权威，这里只是客户端侧的防重缓冲。
 */

export interface PrintedKeyStore {
  has(key: string): boolean;
  add(key: string): void;
}

export class PrintedKeyCache implements PrintedKeyStore {
  private readonly keys: string[] = [];
  private readonly set = new Set<string>();
  private readonly maxSize: number;
  private readonly persist?: (keys: string[]) => void;

  constructor(options: { maxSize?: number; persist?: (keys: string[]) => void; initial?: string[] } = {}) {
    this.maxSize = options.maxSize ?? 1000;
    this.persist = options.persist;
    if (options.initial) {
      for (const key of options.initial) this.add(key);
    }
  }

  has(key: string): boolean {
    return this.set.has(key);
  }

  add(key: string): void {
    if (this.set.has(key)) return;
    this.set.add(key);
    this.keys.push(key);
    while (this.keys.length > this.maxSize) {
      const oldest = this.keys.shift();
      if (oldest) this.set.delete(oldest);
    }
    this.persist?.([...this.keys]);
  }

  values(): string[] {
    return [...this.keys];
  }
}
