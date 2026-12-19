import { describe, expect, it } from "vitest";
import { printJobSchema, type PrintJob, type PrintPayload } from "@restaurant/shared";
import { PrintJobConsumer, backoffDelay, type ConsumerSnapshot, type JobFinishedEvent } from "../electron/print-bridge/job-consumer";
import { PrintedKeyCache } from "../electron/print-bridge/idempotency";
import { PrintDriverError, type DriverStatus, type PrintDriver } from "../electron/print-bridge/types";

const payload: PrintPayload = {
  paperWidth: 80,
  lines: [{ type: "text", text: "后厨单 #1", bold: true }],
};

function makeJob(id: string, idemKey: string): PrintJob {
  return printJobSchema.parse({
    id,
    storeId: "store-1",
    deviceId: "device-1",
    jobType: "KOT",
    refType: "ORDER",
    refId: "order-1",
    idemKey,
    payload,
    status: "SENT",
    attempts: 1,
    printedAt: null,
    createdAt: new Date().toISOString(),
  });
}

class FakeDriver implements PrintDriver {
  readonly name = "fake";
  attempts = 0;
  private readonly failures: Array<Error | null>;

  constructor(failures: Array<Error | null> = []) {
    this.failures = failures;
  }

  async print(): Promise<void> {
    const failure = this.failures[this.attempts] ?? null;
    this.attempts += 1;
    if (failure) throw failure;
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

function setup(options: { failures?: Array<Error | null>; maxAttempts?: number } = {}) {
  const driver = new FakeDriver(options.failures);
  const acks: Array<{ jobId: string; status: string; errorCode?: string }> = [];
  const delays: number[] = [];
  const finished: JobFinishedEvent[] = [];
  const snapshots: ConsumerSnapshot[] = [];
  const consumer = new PrintJobConsumer({
    driver,
    printedKeys: new PrintedKeyCache(),
    ack: async (jobId, input) => {
      acks.push({ jobId, status: input.status, ...(input.errorCode ? { errorCode: input.errorCode } : {}) });
    },
    sleep: async (ms) => {
      delays.push(ms);
    },
    ...(options.maxAttempts ? { maxAttempts: options.maxAttempts } : {}),
    onStatus: (snapshot) => snapshots.push(snapshot),
    onJobFinished: (event) => finished.push(event),
  });
  return { driver, acks, delays, finished, snapshots, consumer };
}

describe("PrintJobConsumer", () => {
  it("打印成功后回执 PRINTED 并记录幂等键", async () => {
    const { driver, acks, finished, consumer } = setup();
    const job = makeJob("job-1", "ORDER:1:KOT:device-1");
    expect(consumer.enqueue(job)).toBe(true);
    await consumer.drain();

    expect(driver.attempts).toBe(1);
    expect(acks).toEqual([{ jobId: "job-1", status: "PRINTED" }]);
    expect(finished).toHaveLength(1);
    expect(finished[0]?.outcome).toBe("PRINTED");
    expect(consumer.snapshot().printed).toBe(1);
    expect(consumer.snapshot().pending).toBe(0);
  });

  it("同幂等键重复触发只出一单：直接回执不重复打印", async () => {
    const { driver, acks, consumer } = setup();
    const first = makeJob("job-1", "ORDER:1:KOT:device-1");
    consumer.enqueue(first);
    await consumer.drain();

    // 服务端补拉或重复推送同幂等键的新任务 ID
    const duplicate = makeJob("job-2", "ORDER:1:KOT:device-1");
    expect(consumer.enqueue(duplicate)).toBe(false);
    await consumer.drain();

    expect(driver.attempts).toBe(1);
    expect(acks.filter((a) => a.status === "PRINTED")).toHaveLength(2);
  });

  it("可恢复错误按指数退避重试，恢复后自动出纸", async () => {
    const { driver, acks, delays, finished, consumer } = setup({
      failures: [
        new PrintDriverError("PAPER_OUT", "打印机缺纸"),
        new PrintDriverError("OFFLINE", "打印机离线"),
        null,
      ],
    });
    consumer.enqueue(makeJob("job-1", "ORDER:1:KOT:device-1"));
    await consumer.drain();

    expect(driver.attempts).toBe(3);
    expect(delays).toEqual([1000, 2000]);
    expect(acks.map((a) => a.status)).toEqual(["FAILED", "FAILED", "PRINTED"]);
    expect(acks[0]?.errorCode).toBe("PAPER_OUT");
    expect(finished.at(-1)?.outcome).toBe("PRINTED");
    expect(consumer.snapshot().printed).toBe(1);
  });

  it("非可恢复错误（未配置打印机）立即失败，不重试", async () => {
    const { driver, acks, delays, finished, consumer } = setup({
      failures: [new PrintDriverError("NOT_CONFIGURED", "未配置打印机地址")],
    });
    consumer.enqueue(makeJob("job-1", "ORDER:1:KOT:device-1"));
    await consumer.drain();

    expect(driver.attempts).toBe(1);
    expect(delays).toEqual([]);
    expect(acks).toEqual([{ jobId: "job-1", status: "FAILED", errorCode: "NOT_CONFIGURED" }]);
    expect(finished[0]?.outcome).toBe("FAILED");
    expect(consumer.snapshot().failed).toBe(1);
  });

  it("可恢复错误达到重试上限后转 DEAD", async () => {
    const { driver, delays, finished, consumer } = setup({
      maxAttempts: 3,
      failures: [
        new PrintDriverError("OFFLINE", "离线"),
        new PrintDriverError("OFFLINE", "离线"),
        new PrintDriverError("OFFLINE", "离线"),
      ],
    });
    consumer.enqueue(makeJob("job-1", "ORDER:1:KOT:device-1"));
    await consumer.drain();

    expect(driver.attempts).toBe(3);
    expect(delays).toEqual([1000, 2000]);
    expect(finished.at(-1)?.outcome).toBe("DEAD");
    expect(consumer.snapshot().dead).toBe(1);
  });

  it("非法任务载荷被拒绝入队", async () => {
    const { driver, consumer } = setup();
    const invalid = { ...makeJob("job-1", "k"), payload: { paperWidth: 80, lines: [] } } as unknown as PrintJob;
    expect(consumer.enqueue(invalid)).toBe(false);
    await consumer.drain();
    expect(driver.attempts).toBe(0);
    expect(consumer.snapshot().lastError).toContain("打印任务格式不合法");
  });

  it("退避延迟封顶", () => {
    expect(backoffDelay(1)).toBe(1000);
    expect(backoffDelay(2)).toBe(2000);
    expect(backoffDelay(10)).toBe(30_000);
  });
});
