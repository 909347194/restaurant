/**
 * 打印桥本机配置存储（userData/bridge-config.json）：
 * - 配置：云端地址、本机 clientId、本机绑定的打印机列表（云端设备编码 ↔ 物理连接参数）；
 * - 运行数据：本机打印历史（最近 30 条）与已处理任务缓存（按 taskNo 幂等，防重复出纸）。
 *
 * 会话凭证不在这里：由 AuthSession 单独加密落盘（auth-session.json）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { app } from "electron";
import {
  DEFAULT_BRIDGE_CONFIG,
  type BridgeConfig,
  type BridgeConfigInput,
  type PrintHistoryItem,
} from "@ipc/ipc";
import { normalizeBridgeConfig } from "../print-bridge/config";
import type { BridgeStore, ProcessedRecords } from "../print-bridge/store";

interface PersistedBridgeFile {
  version: 2;
  config: BridgeConfig;
  history?: PrintHistoryItem[];
  processed?: ProcessedRecords;
}

const MAX_HISTORY = 30;

export class BridgeConfigStore implements BridgeStore {
  private readonly filePath: string;
  private readonly defaultServerUrl: string;

  constructor(options: { filePath?: string; defaultServerUrl?: string } = {}) {
    this.filePath = options.filePath ?? join(app.getPath("userData"), "bridge-config.json");
    this.defaultServerUrl = options.defaultServerUrl || DEFAULT_BRIDGE_CONFIG.serverUrl;
  }

  private read(): PersistedBridgeFile {
    const fallback: PersistedBridgeFile = {
      version: 2,
      config: normalizeBridgeConfig(undefined, { serverUrl: this.defaultServerUrl }),
    };
    if (!existsSync(this.filePath)) return fallback;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<PersistedBridgeFile> & {
        config?: Partial<BridgeConfig>;
      };
      return {
        version: 2,
        config: normalizeBridgeConfig(parsed.config, { serverUrl: this.defaultServerUrl }),
        history: Array.isArray(parsed.history) ? parsed.history.slice(0, MAX_HISTORY) : [],
        processed: parsed.processed && typeof parsed.processed === "object" ? parsed.processed : {},
      };
    } catch {
      return fallback;
    }
  }

  private write(data: PersistedBridgeFile): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(data, null, 2), "utf8");
  }

  load(): { config: BridgeConfig } {
    const data = this.read();
    // 首次启动或旧版本升级：把归一化后的配置（含生成的 clientId）落盘，保证 clientId 稳定
    const rawConfig = existsSync(this.filePath) ? data.config : null;
    if (!rawConfig || !rawConfig.clientId) {
      this.write({ ...data, config: data.config });
    }
    return { config: data.config };
  }

  save(input: BridgeConfigInput): void {
    const data = this.read();
    const config = normalizeBridgeConfig(input, {
      serverUrl: this.defaultServerUrl,
      clientId: data.config.clientId,
    });
    this.write({ ...data, config });
  }

  loadHistory(): PrintHistoryItem[] {
    return this.read().history ?? [];
  }

  saveHistory(items: PrintHistoryItem[]): void {
    const data = this.read();
    this.write({ ...data, history: items.slice(0, MAX_HISTORY) });
  }

  loadProcessed(): ProcessedRecords {
    return this.read().processed ?? {};
  }

  saveProcessed(records: ProcessedRecords): void {
    const data = this.read();
    this.write({ ...data, processed: records });
  }
}
