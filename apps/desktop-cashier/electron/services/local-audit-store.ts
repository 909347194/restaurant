/**
 * 本机操作留痕存储（userData/local-audit.json）：
 * - 主进程落盘：清渲染层缓存/重装不丢，渲染层无法直接改写文件（只能经白名单 IPC 追加）；
 * - 环形上限 MAX_ENTRIES，避免长期装机撑爆文件；
 * - 追加时时间由主进程生成（不信任渲染层时钟）；
 * - 与服务端 operation_logs 分工：影响钱/库存/对外状态的关键动作走服务端双人日志，
 *   本机硬件（打印机绑定、测试打印、清空本机历史、开机自启…）记在这里，设置页可查。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { app } from "electron";
import type { LocalAuditAppendInput, LocalAuditEntry } from "@ipc/ipc";

const MAX_ENTRIES = 100;
const MAX_FIELD = 300;

function isEntry(value: unknown): value is LocalAuditEntry {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.at === "string" &&
    typeof v.action === "string" &&
    typeof v.detail === "string" &&
    typeof v.operator === "string" &&
    (v.storeId === undefined || typeof v.storeId === "string")
  );
}

function clamp(value: unknown, max = MAX_FIELD): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

export class LocalAuditStore {
  private readonly filePath: string;

  constructor(options: { filePath?: string } = {}) {
    this.filePath = options.filePath ?? join(app.getPath("userData"), "local-audit.json");
  }

  private read(): LocalAuditEntry[] {
    if (!existsSync(this.filePath)) return [];
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(isEntry).slice(-MAX_ENTRIES);
    } catch {
      // 文件损坏：丢弃坏数据，从空列表重新累积（不阻断设置页）
      return [];
    }
  }

  private write(entries: LocalAuditEntry[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(entries.slice(-MAX_ENTRIES), null, 2), "utf8");
  }

  /** 读取（新→旧） */
  list(): LocalAuditEntry[] {
    return [...this.read()].reverse();
  }

  /** 追加一条，返回当前完整列表（新→旧） */
  append(input: LocalAuditAppendInput): LocalAuditEntry[] {
    const action = clamp(input?.action, 64).trim();
    if (!action) throw new Error("留痕动作不能为空");
    const record: LocalAuditEntry = {
      at: new Date().toISOString(),
      action,
      detail: clamp(input?.detail),
      operator: clamp(input?.operator, 64).trim() || "未登录",
      ...(typeof input?.storeId === "string" && input.storeId.trim()
        ? { storeId: clamp(input.storeId, 64).trim() }
        : {}),
    };
    const next = [...this.read(), record].slice(-MAX_ENTRIES);
    this.write(next);
    return [...next].reverse();
  }

  /** 清空；清空动作本身留一条系统记录，避免掩盖痕迹 */
  clear(operator: string): LocalAuditEntry[] {
    this.write([]);
    return this.append({
      action: "清空本机操作留痕",
      detail: "此前记录已删除",
      operator: clamp(operator, 64).trim() || "未登录",
    });
  }
}
