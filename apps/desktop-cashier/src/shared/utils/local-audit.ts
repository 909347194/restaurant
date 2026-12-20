/**
 * 本机操作留痕（仅用于「本机硬件」类配置，不改变服务端数据）：
 * - 桌面端（Electron）走主进程 IPC，落 userData/local-audit.json：清渲染层缓存/重装不丢，
 *   渲染层无法直接改写文件；时间由主进程生成，不信任渲染层时钟；
 * - 纯浏览器调试（vite dev）无主进程：降级 localStorage（存储不可用再降级内存）；
 * - 环形上限 MAX_ENTRIES，避免长期装机撑爆存储；
 * - 与服务端 operation_logs 分工：影响钱/库存/对外状态的关键动作走服务端双人日志，
 *   本机硬件（打印机绑定、测试打印、清空本机历史、开机自启…）记在这里，设置页可查。
 */
import type { LocalAuditAppendInput, LocalAuditEntry } from "@ipc/ipc";

export type { LocalAuditEntry, LocalAuditAppendInput } from "@ipc/ipc";

const STORAGE_KEY = "pos_local_audit";
const MAX_ENTRIES = 100;

/** localStorage 不可用时的内存兜底（浏览器隐私模式 / 主进程禁存储） */
let memoryFallback: LocalAuditEntry[] | null = null;

function desktopAudit(): NonNullable<Window["posDesktop"]>["audit"] | null {
  return typeof window !== "undefined" && window.posDesktop ? window.posDesktop.audit : null;
}

function read(): LocalAuditEntry[] {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    // 存储本身不可用（隐私模式/禁用）：才用内存副本兜底
    return memoryFallback ? [...memoryFallback] : [];
  }
  // 存储可用但没有记录：以存储为准，不使用内存副本（避免跨存储实例串数据）
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isEntry).slice(-MAX_ENTRIES);
  } catch {
    // 存储里有损坏数据：直接丢弃
    return [];
  }
}

function write(entries: LocalAuditEntry[]): void {
  const trimmed = entries.slice(-MAX_ENTRIES);
  memoryFallback = [...trimmed];
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // 存储不可用：保留内存副本
  }
}

function isEntry(value: unknown): value is LocalAuditEntry {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.at === "string" &&
    typeof v.action === "string" &&
    typeof v.detail === "string" &&
    typeof v.operator === "string"
  );
}

function appendLocal(entry: LocalAuditAppendInput): LocalAuditEntry[] {
  const record: LocalAuditEntry = {
    at: entry.at ?? new Date().toISOString(),
    action: entry.action,
    detail: entry.detail,
    operator: entry.operator,
    ...(entry.storeId ? { storeId: entry.storeId } : {}),
  };
  const next = [...read(), record].slice(-MAX_ENTRIES);
  write(next);
  return [...next].reverse();
}

/** 追加一条本机操作记录，返回当前完整列表（新→旧） */
export async function appendLocalAudit(entry: LocalAuditAppendInput): Promise<LocalAuditEntry[]> {
  const api = desktopAudit();
  if (api) return api.append(entry);
  return appendLocal(entry);
}

/** 读取本机操作记录（新→旧） */
export async function listLocalAudit(): Promise<LocalAuditEntry[]> {
  const api = desktopAudit();
  if (api) return api.list();
  return [...read()].reverse();
}

/** 清空本机操作记录；清空动作本身留一条系统记录，避免掩盖痕迹 */
export async function clearLocalAudit(operator: string): Promise<LocalAuditEntry[]> {
  const api = desktopAudit();
  if (api) return api.clear(operator);
  write([]);
  return appendLocal({ action: "清空本机操作留痕", detail: "此前记录已删除", operator });
}
