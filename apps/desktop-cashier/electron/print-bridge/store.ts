/**
 * 打印桥本地持久化接口（主进程用 JSON 文件 + safeStorage 实现，测试注入内存实现）。
 */
import type { BridgeConfig, BridgeConfigInput, PrintHistoryItem } from "@ipc/ipc";
import type { ProcessedOutcome } from "./processed-store";

export type ProcessedRecords = Record<string, { result: ProcessedOutcome; at: number }>;

export interface BridgeStore {
  load(): { config: BridgeConfig };
  save(config: BridgeConfigInput): void;
  loadHistory(): PrintHistoryItem[];
  saveHistory(items: PrintHistoryItem[]): void;
  loadProcessed(): ProcessedRecords;
  saveProcessed(records: ProcessedRecords): void;
}
