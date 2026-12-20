import { describe, expect, it } from "vitest";
import type { PrintAckResult, PrintDispatchPayload } from "@ipc/print-contract";
import { ProcessedTaskCache } from "../electron/print-bridge/processed-store";
import { PrintTaskConsumer, type PrintTaskEvent } from "../electron/print-bridge/task-consumer";
import { PrintDriverError, type DriverStatus, type PrintDriver } from "../electron/print-bridge/types";
import type { PrintDocument } from "../electron/print-bridge/document";

function payload(overrides: Partial<PrintDispatchPayload> = {}): PrintDispatchPayload {
  return {
    taskNo: "PT-20261219-000001",
    storeId: "store-1",
    printerId: "printer-1",
    printerCode: "FRONT-01",
    kind: "FRONT",
    host: "192.168.1.50",
    port: 9100,
    profile: "generic-escpos",
    templateId: "receipt-default",
    data: { orderNo: "SO-001", totalAmount: 88 },
    attempt: 1,
    ...overrides,
  };
}

class FakeDriver implements PrintDriver {
  readonly name = "fake";
  printed: PrintDocument[] = [];
  private readonly failures: Array<Error | null>;
  private attempt = 0;

  constructor(failures: Array<Error | null> = []) {
    this.failures = failures;
  }

  async print(document: PrintDocument): Promise<void> {
    const failure = this.failures[this.attempt] ?? null;
    this.attempt += 1;
    if (failure) throw failure;
    this.printed.push(document);
  }

  async status(): Promise<DriverStatus> {
    return {
      online: true,
      paperOut: false,
      coverOpen: false,
      error: null,
      supportedStatus: true,
      checkedAt: Date.now(),
    };
  }
}

function setup(options: { failures?: Array<Error | null>; bind?: boolean } = {}) {
  const driver = new FakeDriver(options.failures);
  const acks: Array<{ taskNo: string; result: PrintAckResult; reason?: string }> = [];
  const events: PrintTaskEvent[] = [];
  const retryable: string[] = [];
  const processed = new ProcessedTaskCache();
  const consumer = new PrintTaskConsumer({
    resolveDriver: (code) =>
      options.bind === false || code !== "FRONT-01" ? null : { driver, paperWidth: 80 },
    ack: async (taskNo, result, reason) => {
      acks.push({ taskNo, result, ...(reason ? { reason } : {}) });
    },
    processed,
    onEvent: (event) => events.push(event),
    onRetryableFailure: (taskNo) => retryable.push(taskNo),
    now: () => 1_700_000_000_000,
  });
  return { driver, acks, events, retryable, processed, consumer };
}

describe("PrintTaskConsumer", () => {
  it("出纸成功 → 回执 PRINTED 并写入已处理缓存", async () => {
    const { driver, acks, events, processed, consumer } = setup();
    expect(consumer.enqueue(payload())).toBe(true);
    await consumer.drain();
    expect(driver.printed).toHaveLength(1);
    expect(acks).toEqual([{ taskNo: "PT-20261219-000001", result: "PRINTED" }]);
    expect(processed.get("PT-20261219-000001")).toBe("PRINTED");
    expect(events[0]?.result).toBe("PRINTED");
    expect(consumer.pendingCount).toBe(0);
  });

  it("本机未绑定打印机 → 回执发出前失败并请求重新拉取", async () => {
    const { driver, acks, retryable, processed, consumer } = setup({ bind: false });
    consumer.enqueue(payload());
    await consumer.drain();
    expect(driver.printed).toHaveLength(0);
    expect(acks[0]?.result).toBe("FAILED_BEFORE_PRINT");
    expect(acks[0]?.reason).toContain("未绑定打印机");
    expect(retryable).toEqual(["PT-20261219-000001"]);
    // 发出前失败不写缓存，云端回 PENDING 后重试是安全的
    expect(processed.has("PT-20261219-000001")).toBe(false);
  });

  it("未知模板 → 回执发出前失败，不调用驱动", async () => {
    const { driver, acks, retryable, consumer } = setup();
    consumer.enqueue(payload({ templateId: "no-such-template" }));
    await consumer.drain();
    expect(driver.printed).toHaveLength(0);
    expect(acks[0]?.result).toBe("FAILED_BEFORE_PRINT");
    expect(acks[0]?.reason).toContain("未知打印模板");
    expect(retryable).toHaveLength(1);
  });

  it("连接阶段失败（缺纸/离线）→ 发出前失败，可重试", async () => {
    const { driver, acks, retryable, processed, consumer } = setup({
      failures: [new PrintDriverError("PAPER_OUT", "打印机缺纸", "before-send")],
    });
    consumer.enqueue(payload());
    await consumer.drain();
    expect(driver.printed).toHaveLength(0);
    expect(acks[0]?.result).toBe("FAILED_BEFORE_PRINT");
    expect(acks[0]?.reason).toContain("缺纸");
    expect(retryable).toEqual(["PT-20261219-000001"]);
    expect(processed.has("PT-20261219-000001")).toBe(false);
  });

  it("写出后无确认 → 回执结果未知并写入缓存，禁止重打", async () => {
    const { driver, acks, retryable, processed, consumer } = setup({
      failures: [new PrintDriverError("TIMEOUT", "打印机响应超时", "after-send")],
    });
    consumer.enqueue(payload());
    await consumer.drain();
    expect(driver.printed).toHaveLength(0);
    expect(acks[0]?.result).toBe("UNKNOWN_AFTER_SEND");
    expect(processed.get("PT-20261219-000001")).toBe("UNKNOWN_AFTER_SEND");
    // 结果未知绝不能触发自动重试
    expect(retryable).toHaveLength(0);

    // 同 taskNo 再次下发：不二次出纸，只补发 UNKNOWN 回执
    expect(consumer.enqueue(payload())).toBe(false);
    await consumer.drain();
    expect(driver.printed).toHaveLength(0);
    expect(acks.at(-1)?.result).toBe("UNKNOWN_AFTER_SEND");
  });

  it("已打印任务重复下发 → 不再出纸，只重发 PRINTED 回执", async () => {
    const { driver, acks, consumer } = setup();
    consumer.enqueue(payload());
    await consumer.drain();
    expect(consumer.enqueue(payload())).toBe(false);
    await consumer.drain();
    expect(driver.printed).toHaveLength(1);
    expect(acks).toHaveLength(2);
    expect(acks.every((ack) => ack.result === "PRINTED")).toBe(true);
  });

  it("队列内同 taskNo 去重，串行消费", async () => {
    const { driver, consumer } = setup();
    expect(consumer.enqueue(payload())).toBe(true);
    expect(consumer.enqueue(payload())).toBe(false);
    expect(consumer.enqueue(payload({ taskNo: "PT-20261219-000002", templateId: "kitchen-default" }))).toBe(true);
    expect(consumer.pendingCount).toBe(2);
    await consumer.drain();
    expect(driver.printed).toHaveLength(2);
    expect(driver.printed[0]?.paperWidth).toBe(80);
  });

  it("非法下发载荷直接丢弃", () => {
    const { consumer } = setup();
    expect(consumer.enqueue({ taskNo: "x" })).toBe(false);
    expect(consumer.pendingCount).toBe(0);
  });

  it("回执失败不阻塞队列", async () => {
    const driver = new FakeDriver();
    const processed = new ProcessedTaskCache();
    const events: PrintTaskEvent[] = [];
    const consumer = new PrintTaskConsumer({
      resolveDriver: () => ({ driver, paperWidth: 80 }),
      ack: async () => {
        throw new Error("socket down");
      },
      processed,
      onEvent: (event) => events.push(event),
    });
    consumer.enqueue(payload());
    await consumer.drain();
    expect(processed.get("PT-20261219-000001")).toBe("PRINTED");
    expect(events).toHaveLength(1);
  });
});

describe("ProcessedTaskCache", () => {
  it("按上限淘汰最旧记录并支持持久化", () => {
    const persisted: Array<Record<string, unknown>> = [];
    const cache = new ProcessedTaskCache({
      maxSize: 2,
      persist: (records) => persisted.push(records),
      now: () => 1,
    });
    cache.mark("a", "PRINTED", 1);
    cache.mark("b", "UNKNOWN_AFTER_SEND", 2);
    cache.mark("c", "PRINTED", 3);
    expect(cache.has("a")).toBe(false);
    expect(cache.get("b")).toBe("UNKNOWN_AFTER_SEND");
    expect(cache.size).toBe(2);
    expect(persisted.at(-1)).toEqual({
      b: { result: "UNKNOWN_AFTER_SEND", at: 2 },
      c: { result: "PRINTED", at: 3 },
    });
  });
});
