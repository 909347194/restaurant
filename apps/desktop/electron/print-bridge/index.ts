/**
 * 门店打印桥（常驻主进程服务，不依赖渲染层是否登录，§5.3）：
 * 设备凭证认证 → Socket.IO 收 print:job / 重连补拉 → 幂等消费 → 静默打印 → ACK；
 * 同时探测打印机硬件状态（在线/缺纸/开盖）并周期心跳回传云端。
 */
import {
  PRINT_HEARTBEAT_INTERVAL_MS,
  type AckPrintJobInput,
  type PrintDeviceStatus,
  type PrintJob,
  type PrintPayload,
} from "@restaurant/shared";
import type {
  BridgeConfig,
  BridgeConfigInput,
  BridgeSocketState,
  BridgeStatus,
  LocalPrinterStatus,
  TestPrintResult,
} from "@ipc/ipc";
import { DEFAULT_BRIDGE_CONFIG } from "@ipc/ipc";
import { PrintBridgeApi } from "./api";
import { deriveDeviceStatus, INITIAL_PRINTER_STATUS, toLocalPrinterStatus } from "./device-status";
import { createDriver } from "./drivers/retail-print-kit.driver";
import { isAddressValid } from "./drivers/profile";
import { PrintedKeyCache } from "./idempotency";
import { PrintJobConsumer } from "./job-consumer";
import { BridgeSocket } from "./socket-client";
import type { PrintDriver } from "./types";

/** 配置持久化接口（主进程用 safeStorage 加密凭证实现，测试可注入内存实现） */
export interface BridgeStore {
  load(): { config: BridgeConfig; secret: string };
  save(input: BridgeConfigInput): void;
  loadPrintedKeys(): string[];
  savePrintedKeys(keys: string[]): void;
}

export interface BridgeLogger {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

export interface PrintBridgeOptions {
  store: BridgeStore;
  logger?: BridgeLogger;
  onStatusChange?: (status: BridgeStatus) => void;
  driverFactory?: (config: BridgeConfig) => PrintDriver;
}

const silentLogger: BridgeLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function isConfigured(config: BridgeConfig, secret: string): boolean {
  return Boolean(config.serverUrl.trim() && config.deviceId.trim() && secret.trim());
}

export class PrintBridge {
  private readonly store: BridgeStore;
  private readonly logger: BridgeLogger;
  private readonly driverFactory: (config: BridgeConfig) => PrintDriver;
  private readonly listeners = new Set<(status: BridgeStatus) => void>();

  private config: BridgeConfig = { ...DEFAULT_BRIDGE_CONFIG };
  private secret = "";
  private socketState: BridgeSocketState = "DISCONNECTED";
  private printer: LocalPrinterStatus = { ...INITIAL_PRINTER_STATUS };
  private deviceStatus: PrintDeviceStatus = "OFFLINE";
  private pendingJobs = 0;
  private printedToday = 0;
  private printedDay = "";
  private lastHeartbeatAt: number | null = null;
  private lastJobAt: number | null = null;
  private lastError: string | null = null;

  private driver: PrintDriver | null = null;
  private api: PrintBridgeApi | null = null;
  private socket: BridgeSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: PrintBridgeOptions) {
    this.store = options.store;
    this.logger = options.logger ?? silentLogger;
    this.driverFactory =
      options.driverFactory ??
      ((config) =>
        createDriver({
          transport: config.transport,
          address: config.address,
          paperWidth: config.paperWidth,
          profileId: config.profileId,
          encoding: config.encoding,
        }));
    if (options.onStatusChange) this.listeners.add(options.onStatusChange);
  }

  async start(): Promise<void> {
    await this.reloadRuntime();
  }

  stop(): void {
    this.stopRuntime();
  }

  onStatus(listener: (status: BridgeStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getConfig(): BridgeConfig {
    return { ...this.config, hasSecret: Boolean(this.secret) };
  }

  getStatus(): BridgeStatus {
    return {
      configured: isConfigured(this.config, this.secret),
      socketState: this.socketState,
      deviceStatus: this.deviceStatus,
      printer: { ...this.printer },
      pendingJobs: this.pendingJobs,
      printedToday: this.printedToday,
      lastHeartbeatAt: this.lastHeartbeatAt,
      lastJobAt: this.lastJobAt,
      lastError: this.lastError,
      config: this.getConfig(),
    };
  }

  async saveConfig(input: BridgeConfigInput): Promise<BridgeStatus> {
    this.store.save(input);
    await this.reloadRuntime();
    return this.getStatus();
  }

  async reconnect(): Promise<BridgeStatus> {
    await this.reloadRuntime();
    return this.getStatus();
  }

  /** 本地测试打印：不依赖云端绑定，用于装机/换纸后验证硬件链路 */
  async testPrint(payload?: PrintPayload): Promise<TestPrintResult> {
    const config = this.config;
    if (!isAddressValid(config.transport, config.address)) {
      return { ok: false, error: "未配置打印机地址，请先填写并保存" };
    }
    const driver =
      this.driver ??
      this.driverFactory({
        ...config,
        address: config.address,
      });
    try {
      await driver.print(payload ?? buildTestPayload(config.paperWidth));
      await this.refreshStatus();
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastError = `测试打印失败：${message}`;
      this.emit();
      return { ok: false, error: message };
    }
  }

  /** 主动探测一次打印机硬件状态并上报心跳 */
  async refreshStatus(): Promise<BridgeStatus> {
    if (!this.driver) return this.getStatus();
    const status = await this.driver.status();
    this.printer = toLocalPrinterStatus(status);
    this.deviceStatus = deriveDeviceStatus(this.printer);
    if (this.api) {
      try {
        await this.api.heartbeat({
          status: this.deviceStatus,
          ...(this.printer.error ? { errorMessage: this.printer.error.slice(0, 200) } : {}),
        });
        this.lastHeartbeatAt = Date.now();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.lastError = `心跳上报失败：${message}`;
      }
    }
    this.emit();
    return this.getStatus();
  }

  private async reloadRuntime(): Promise<void> {
    this.stopRuntime();
    const stored = this.store.load();
    this.config = { ...DEFAULT_BRIDGE_CONFIG, ...stored.config };
    this.secret = stored.secret;
    this.lastError = null;

    if (!isConfigured(this.config, this.secret)) {
      this.socketState = "DISCONNECTED";
      this.deviceStatus = "OFFLINE";
      this.printer = { ...INITIAL_PRINTER_STATUS };
      this.logger.warn("[print-bridge] 未绑定云端设备凭证，打印桥待配置");
      this.emit();
      return;
    }

    const config = this.config;
    const api = new PrintBridgeApi({
      baseUrl: config.serverUrl,
      deviceId: config.deviceId,
      secret: this.secret,
    });
    const driver = this.driverFactory(config);
    const printedKeys = new PrintedKeyCache({
      initial: this.store.loadPrintedKeys(),
      persist: (keys) => this.store.savePrintedKeys(keys),
    });
    const socketRef: { current: BridgeSocket | null } = { current: null };

    const consumer = new PrintJobConsumer({
      driver,
      printedKeys,
      ack: async (jobId: string, input: AckPrintJobInput) => {
        await api.ack(jobId, input);
        socketRef.current?.emitAck(jobId, input.status);
      },
      onStatus: (snapshot) => {
        this.pendingJobs = snapshot.pending;
        this.syncDailyCounter(snapshot.printed);
        if (snapshot.lastError) this.lastError = snapshot.lastError;
        this.emit();
      },
      onJobFinished: (event) => {
        this.lastJobAt = Date.now();
        this.logger.info(`[print-bridge] 任务 ${event.job.id}（${event.job.jobType}）→ ${event.outcome}`);
        if (event.error) this.lastError = event.error.message;
        this.emit();
      },
    });

    const socket = new BridgeSocket({
      serverUrl: config.serverUrl,
      deviceId: config.deviceId,
      secret: this.secret,
      onJob: (job: PrintJob) => {
        this.pendingJobs = consumer.pendingCount + 1;
        if (consumer.enqueue(job)) void consumer.drain();
      },
      onConnected: () => {
        this.logger.info("[print-bridge] Socket 已连接，开始补拉未确认任务");
        void this.pullPending(api, consumer);
        void this.refreshStatus();
      },
      onStateChange: (state) => {
        this.socketState = state;
        this.emit();
      },
      onError: (message) => {
        this.lastError = message;
        this.emit();
      },
    });
    socketRef.current = socket;

    this.api = api;
    this.driver = driver;
    this.socket = socket;

    socket.connect();
    this.heartbeatTimer = setInterval(() => {
      void this.refreshStatus();
    }, PRINT_HEARTBEAT_INTERVAL_MS);
    void this.refreshStatus();
  }

  private async pullPending(api: PrintBridgeApi, consumer: PrintJobConsumer): Promise<void> {
    try {
      const jobs = await api.pendingJobs();
      for (const job of jobs) consumer.enqueue(job);
      this.pendingJobs = consumer.pendingCount;
      if (jobs.length > 0) {
        this.logger.info(`[print-bridge] 补拉到 ${jobs.length} 条未确认任务`);
        await consumer.drain();
      }
      this.emit();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastError = `补拉任务失败：${message}`;
      this.emit();
    }
  }

  private stopRuntime(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.socket?.disconnect();
    this.socket = null;
    this.api = null;
    this.driver = null;
    this.socketState = "DISCONNECTED";
  }

  private syncDailyCounter(total: number): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.printedDay) {
      this.printedDay = today;
      this.printedToday = 0;
    }
    this.printedToday = total;
  }

  private emit(): void {
    const status = this.getStatus();
    for (const listener of this.listeners) {
      try {
        listener(status);
      } catch (err) {
        this.logger.error("[print-bridge] 状态监听异常", err);
      }
    }
  }
}

/** 测试打印页：含中文、对齐、分隔线，用于装机验收（GB18030 中文不乱码） */
export function buildTestPayload(paperWidth: 58 | 80): PrintPayload {
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  return {
    paperWidth,
    lines: [
      { type: "text", text: "餐饮收银台 · 打印测试页", align: "center", bold: true, size: "double" },
      { type: "divider" },
      { type: "text", text: "后厨单 KOT / 顾客小票 / 交班单", align: "left" },
      { type: "text", text: "中文编码：GB18030", align: "left" },
      { type: "text", text: `打印时间：${stamp}`, align: "left" },
      { type: "text", text: "右对齐金额：¥123.45", align: "right" },
      { type: "divider" },
      { type: "text", text: "打印机链路正常", align: "center", bold: true },
      { type: "feed", lines: 2 },
    ],
    cut: true,
  };
}
