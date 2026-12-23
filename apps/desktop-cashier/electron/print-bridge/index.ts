/**
 * 门店打印桥（主进程常驻服务）：
 * 员工登录会话续期 → Socket.IO 动态令牌鉴权 → 注册打印客户端（重连补发 PENDING）→
 * 收 print:task:dispatch → 本机幂等去重 → 模板渲染 → 静默打印 → print:task:ack 回执；
 * 同时周期探测各打印机硬件状态（在线/缺纸/开盖）并维护本机打印历史。
 *
 * 与云端状态机的边界：
 * - 发出前失败（未绑定/模板未知/连不上/缺纸/开盖）→ 回 FAILED_BEFORE_PRINT，云端回 PENDING 自动重试，
 *   本机在回执后延迟重新注册拉取重试任务（云端重试上限 maxRetry=3 兜底）；
 * - 数据已发出但无出纸确认 → 回 UNKNOWN_AFTER_SEND，云端转 UNKNOWN，本机记入 processed 缓存绝不重打；
 * - 出纸成功 → 回 PRINTED，同样记入 processed 缓存防重复下发时二次出纸。
 */
import {
  DEFAULT_BRIDGE_CONFIG,
  type BridgeConfig,
  type BridgeConfigInput,
  type BridgeSocketState,
  type BridgeStatus,
  type PrintHistoryItem,
  type PrinterRuntimeStatus,
  type TestPrintResult,
} from "@ipc/ipc";
import type { LocalPrinterBinding } from "@ipc/print-options";
import type { PrintAckResult } from "@ipc/print-contract";
import { normalizeBridgeConfig } from "./config";
import { buildTestDocument } from "./document";
import { ProcessedTaskCache } from "./processed-store";
import { BridgeSocket } from "./socket-client";
import type { BridgeStore } from "./store";
import { PrintTaskConsumer, type PrintTaskEvent } from "./task-consumer";
import { createDriver } from "./drivers/retail-print-kit.driver";
import { isAddressValid } from "./drivers/profile";
import type { BridgeAuth, PrintDriver } from "./types";

export interface BridgeLogger {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

export interface PrintBridgeOptions {
  store: BridgeStore;
  auth: BridgeAuth;
  logger?: BridgeLogger;
  onStatusChange?: (status: BridgeStatus) => void;
  driverFactory?: (binding: LocalPrinterBinding) => PrintDriver;
  now?: () => number;
  statusIntervalMs?: number;
  reRegisterDelayMs?: number;
}

const silentLogger: BridgeLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const MAX_HISTORY = 30;
const DEFAULT_STATUS_INTERVAL_MS = 30_000;
const DEFAULT_RE_REGISTER_DELAY_MS = 3_000;

function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export class PrintBridge {
  private readonly store: BridgeStore;
  private readonly auth: BridgeAuth;
  private readonly logger: BridgeLogger;
  private readonly driverFactory: (binding: LocalPrinterBinding) => PrintDriver;
  private readonly now: () => number;
  private readonly statusIntervalMs: number;
  private readonly reRegisterDelayMs: number;
  private readonly listeners = new Set<(status: BridgeStatus) => void>();

  private config: BridgeConfig = normalizeBridgeConfig(undefined);
  private history: PrintHistoryItem[] = [];
  private processed = new ProcessedTaskCache();
  private socket: BridgeSocket | null = null;
  private consumer: PrintTaskConsumer | null = null;
  private readonly drivers = new Map<string, { signature: string; driver: PrintDriver }>();
  private readonly printerStatus = new Map<string, PrinterRuntimeStatus>();
  private socketState: BridgeSocketState = "DISCONNECTED";
  private storeId: string | null = null;
  private lastError: string | null = null;
  private lastJobAt: number | null = null;

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private reRegisterTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeAuth: (() => void) | null = null;
  private started = false;
  private generation = 0;
  private registering = false;
  private probing = false;
  /** 收银台当前活动门店（渲染层切换门店时同步）；为空时回退账号绑定门店 */
  private activeStoreId: string | null = null;
  /** 注册进行中收到待打提示：本轮结束后再补一次 register，不漏掉提示 */
  private hintRegisterScheduled = false;

  constructor(options: PrintBridgeOptions) {
    this.store = options.store;
    this.auth = options.auth;
    this.logger = options.logger ?? silentLogger;
    this.driverFactory =
      options.driverFactory ??
      ((binding) =>
        createDriver({
          transport: binding.transport,
          address: binding.address,
          paperWidth: binding.paperWidth,
          profileId: binding.profileId,
          encoding: binding.encoding,
        }));
    this.now = options.now ?? Date.now;
    this.statusIntervalMs = options.statusIntervalMs ?? DEFAULT_STATUS_INTERVAL_MS;
    this.reRegisterDelayMs = options.reRegisterDelayMs ?? DEFAULT_RE_REGISTER_DELAY_MS;
    if (options.onStatusChange) this.listeners.add(options.onStatusChange);
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.config = normalizeBridgeConfig(this.store.load().config);
    this.history = this.store.loadHistory().slice(0, MAX_HISTORY);
    this.processed = new ProcessedTaskCache({
      initial: this.store.loadProcessed(),
      persist: (records) => this.store.saveProcessed(records),
      now: this.now,
    });
    this.unsubscribeAuth = this.auth.onChange(() => {
      void this.onAuthChanged();
    });
    await this.connect();
    this.pollTimer = setInterval(() => {
      void this.refreshStatus();
    }, this.statusIntervalMs);
    this.pollTimer.unref?.();
  }

  stop(): void {
    this.started = false;
    this.generation += 1;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.teardownRuntime();
    this.unsubscribeAuth?.();
    this.unsubscribeAuth = null;
    this.socketState = "DISCONNECTED";
  }

  onStatus(listener: (status: BridgeStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getConfig(): BridgeConfig {
    return { ...this.config, printers: this.config.printers.map((p) => ({ ...p })) };
  }

  getStatus(): BridgeStatus {
    const now = this.now();
    const today = dayKey(now);
    const printers: PrinterRuntimeStatus[] = this.config.printers.map((binding) => {
      const status = this.printerStatus.get(binding.code);
      return (
        status ?? {
          code: binding.code,
          name: binding.name || binding.code,
          online: false,
          paperOut: false,
          coverOpen: false,
          error: null,
          checkedAt: null,
        }
      );
    });
    return {
      configured: this.config.printers.length > 0,
      authenticated: this.auth.isAuthenticated(),
      socketState: this.socketState,
      storeId: this.storeId,
      clientId: this.config.clientId,
      printers,
      pendingJobs: this.consumer?.pendingCount ?? 0,
      printedToday: this.history.filter(
        (item) => item.result === "PRINTED" && dayKey(item.at) === today,
      ).length,
      lastJobAt: this.lastJobAt,
      lastError: this.lastError,
      history: this.history.map((item) => ({ ...item })),
      config: this.getConfig(),
    };
  }

  /**
   * 同步收银台当前活动门店（超管/多店账号在顶部切店时由渲染层调用）。
   * 打印桥始终以当前收银门店注册：否则切店后仍给旧店出票、新店任务无人拉取；
   * 超管账号本身不绑定门店（/auth/me storeId=null）时也能凭所选门店激活打印桥。
   */
  async setStore(storeId: string | null): Promise<BridgeStatus> {
    const next = storeId && storeId.trim() ? storeId.trim() : null;
    if (next === this.activeStoreId) return this.getStatus();
    this.activeStoreId = next;
    if (this.started && this.auth.isAuthenticated() && this.config.printers.length > 0) {
      await this.connect();
    } else {
      this.emit();
    }
    return this.getStatus();
  }

  async saveConfig(input: BridgeConfigInput): Promise<BridgeStatus> {
    const normalized = normalizeBridgeConfig(input, {
      serverUrl: this.config.serverUrl,
      clientId: this.config.clientId,
    });
    this.store.save(normalized);
    this.config = normalized;
    this.drivers.clear();
    this.printerStatus.clear();
    await this.connect();
    return this.getStatus();
  }

  async reconnect(): Promise<BridgeStatus> {
    await this.connect();
    return this.getStatus();
  }

  clearHistory(): BridgeStatus {
    this.history = [];
    this.store.saveHistory([]);
    this.emit();
    return this.getStatus();
  }

  /** 本机测试打印：不依赖云端，用于装机/换纸后验证硬件链路（中文编码/切刀） */
  async testPrint(printerCode?: string): Promise<TestPrintResult> {
    const binding = printerCode
      ? this.config.printers.find((p) => p.code === printerCode)
      : this.config.printers[0];
    if (!binding) {
      return { ok: false, error: "请先绑定并保存打印机" };
    }
    if (!isAddressValid(binding.transport, binding.address)) {
      return { ok: false, error: "打印机地址未配置或格式不合法" };
    }
    try {
      await this.driverFor(binding).print(
        buildTestDocument(binding.paperWidth, binding.name || binding.code),
      );
      await this.refreshStatus();
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastError = `测试打印失败：${message}`;
      this.emit();
      return { ok: false, error: message };
    }
  }

  /** 探测全部已绑定打印机硬件状态（在线/缺纸/开盖），并广播状态 */
  async refreshStatus(): Promise<BridgeStatus> {
    if (this.probing || this.config.printers.length === 0) return this.getStatus();
    this.probing = true;
    try {
      await Promise.all(
        this.config.printers.map(async (binding) => {
          if (!isAddressValid(binding.transport, binding.address)) {
            this.printerStatus.set(binding.code, {
              code: binding.code,
              name: binding.name || binding.code,
              online: false,
              paperOut: false,
              coverOpen: false,
              error: "未配置打印机地址",
              checkedAt: this.now(),
            });
            return;
          }
          try {
            const status = await this.driverFor(binding).status();
            this.printerStatus.set(binding.code, {
              code: binding.code,
              name: binding.name || binding.code,
              online: status.online,
              paperOut: status.paperOut,
              coverOpen: status.coverOpen,
              error: status.error,
              checkedAt: status.checkedAt,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.printerStatus.set(binding.code, {
              code: binding.code,
              name: binding.name || binding.code,
              online: false,
              paperOut: false,
              coverOpen: false,
              error: message,
              checkedAt: this.now(),
            });
          }
        }),
      );
    } finally {
      this.probing = false;
    }
    this.emit();
    return this.getStatus();
  }

  // ---------- 连接与注册 ----------

  private async connect(): Promise<void> {
    const generation = ++this.generation;
    this.teardownRuntime();
    this.socketState = "DISCONNECTED";
    this.lastError = null;
    this.emit();

    if (this.config.printers.length === 0) {
      this.logger.info("[print-bridge] 未绑定本机打印机，打印桥待配置");
      return;
    }
    if (!this.auth.isAuthenticated()) {
      this.socketState = "UNAUTHORIZED";
      this.lastError = "请先登录收银台以激活打印桥";
      this.emit();
      return;
    }

    this.socketState = "CONNECTING";
    this.emit();

    const identity = await this.auth.getIdentity();
    if (generation !== this.generation) return;
    if (!identity) {
      this.socketState = "UNAUTHORIZED";
      this.lastError = "登录会话已失效或账号未绑定门店，请重新登录";
      this.emit();
      return;
    }
    const effectiveStoreId = this.activeStoreId ?? identity.storeId;
    if (!effectiveStoreId) {
      this.socketState = "UNAUTHORIZED";
      this.lastError = "当前未选择门店（或账号未绑定门店），请先在顶部选择门店后再启用打印桥";
      this.emit();
      return;
    }
    this.storeId = effectiveStoreId;

    this.consumer = new PrintTaskConsumer({
      resolveDriver: (printerCode) => {
        const binding = this.config.printers.find((p) => p.code === printerCode);
        if (!binding) return null;
        return { driver: this.driverFor(binding), paperWidth: binding.paperWidth };
      },
      ack: async (taskNo, result, reason) => {
        await this.sendAck(taskNo, result, reason);
      },
      processed: this.processed,
      now: this.now,
      onEvent: (event) => this.recordEvent(event),
      onRetryableFailure: () => this.scheduleReRegister(),
      onPendingChange: () => this.emit(),
    });

    const socket = new BridgeSocket({
      serverUrl: this.config.serverUrl,
      getToken: () => this.auth.getAccessToken(),
      onReady: () => {
        this.socketState = "CONNECTED";
        this.lastError = null;
        this.emit();
        void this.registerClient();
      },
      onDispatch: (payload) => {
        if (this.consumer?.enqueue(payload)) void this.consumer.drain();
        this.emit();
      },
      onHint: () => {
        this.onPendingHint();
      },
      onStateChange: (state) => {
        this.socketState = state;
        this.emit();
      },
      onError: (message) => {
        this.lastError = message;
        this.emit();
      },
      onAuthLost: () => {
        // 令牌过期/失效：作废缓存令牌，下次握手用 refresh token 换新
        this.auth.invalidateAccessToken();
      },
    });
    this.socket = socket;
    socket.connect();
  }

  private async registerClient(): Promise<void> {
    if (this.registering || !this.socket?.connected || !this.storeId) return;
    this.registering = true;
    try {
      const result = await this.socket.register({
        clientId: this.config.clientId,
        storeId: this.storeId,
        printerCodes: this.config.printers.map((p) => p.code),
      });
      if (!result.ok) {
        this.lastError = "打印客户端注册失败（账号可能无该门店权限）";
        this.emit();
        return;
      }
      this.logger.info(
        `[print-bridge] 客户端 ${this.config.clientId} 已注册，补发 ${result.dispatched} 条待打任务`,
      );
      if (result.dispatched > 0) this.emit();
    } finally {
      this.registering = false;
      if (this.hintRegisterScheduled) {
        this.hintRegisterScheduled = false;
        if (this.socket?.connected) void this.registerClient();
      }
    }
  }

  /** 云端待打提示：重新注册拉取 PENDING（与重连补发同一入口）；正在注册则合并到本轮之后 */
  private onPendingHint(): void {
    if (!this.socket?.connected || !this.storeId) return;
    if (this.registering) {
      this.hintRegisterScheduled = true;
      return;
    }
    void this.registerClient();
  }

  /**
   * 发出前失败回执后，云端把任务退回 PENDING 但不会主动重推；
   * 本机延迟重新注册一次把 PENDING 拉回来重试（重试次数由云端 retryCount 上限兜底）。
   */
  private scheduleReRegister(): void {
    if (this.reRegisterTimer) return;
    this.reRegisterTimer = setTimeout(() => {
      this.reRegisterTimer = null;
      if (this.socket?.connected) void this.registerClient();
    }, this.reRegisterDelayMs);
    this.reRegisterTimer.unref?.();
  }

  private async sendAck(taskNo: string, result: PrintAckResult, reason?: string): Promise<void> {
    const socket = this.socket;
    if (!socket) throw new Error("打印桥未连接");
    const ok = await socket.ack({
      taskNo,
      result,
      ...(reason ? { reason: reason.slice(0, 200) } : {}),
    });
    if (!ok) {
      this.lastError = `回执未送达云端（${taskNo}）`;
      this.emit();
    }
  }

  private recordEvent(event: PrintTaskEvent): void {
    const item: PrintHistoryItem = {
      taskNo: event.taskNo,
      kind: event.kind,
      templateId: event.templateId,
      printerCode: event.printerCode,
      result: event.result,
      reason: event.reason,
      at: event.at,
    };
    this.history = [item, ...this.history].slice(0, MAX_HISTORY);
    this.store.saveHistory(this.history);
    this.lastJobAt = event.at;
    if (event.result !== "PRINTED" && event.reason) this.lastError = event.reason;
    this.logger.info(
      `[print-bridge] 任务 ${event.taskNo} → ${event.result}${event.reason ? `（${event.reason}）` : ""}`,
    );
    this.emit();
  }

  private async onAuthChanged(): Promise<void> {
    if (!this.started) return;
    if (this.auth.isAuthenticated()) {
      await this.connect();
      return;
    }
    this.generation += 1;
    this.activeStoreId = null;
    this.teardownRuntime();
    this.socketState = "UNAUTHORIZED";
    this.lastError = "登录已退出，打印桥已停止";
    this.emit();
  }

  private driverFor(binding: LocalPrinterBinding): PrintDriver {
    const signature = JSON.stringify(binding);
    const cached = this.drivers.get(binding.code);
    if (cached && cached.signature === signature) return cached.driver;
    const driver = this.driverFactory(binding);
    this.drivers.set(binding.code, { signature, driver });
    return driver;
  }

  private teardownRuntime(): void {
    if (this.reRegisterTimer) {
      clearTimeout(this.reRegisterTimer);
      this.reRegisterTimer = null;
    }
    this.hintRegisterScheduled = false;
    this.socket?.disconnect();
    this.socket = null;
    this.consumer = null;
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

export { DEFAULT_BRIDGE_CONFIG };
