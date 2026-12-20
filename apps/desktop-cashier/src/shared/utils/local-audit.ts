/**
 * 本机操作留痕（仅用于「本机硬件」类配置，不改变服务端数据）：
 * - 落 localStorage（Electron 下即 userData 持久化），存储不可用时降级到内存；
 * - 环形上限 MAX_ENTRIES，避免长期装机把本地存储撑爆；
 * - 与服务端 operation_logs 分工：服务端只记会影响钱/库存/对外状态的关键动作，
 *   本机硬件（打印机绑定、测试打印、清空本机历史、开机自启…）记在这里，页面可查。
 * 注意：本机清缓存/重装会丢失记录，不用于资金审计；资金操作一律走服务端双人日志。
 */

export interface LocalAuditEntry {
  /** ISO 时间戳 */
  at: string;
  /** 动作名，如「保存打印桥配置」 */
  action: string;
  /** 动作详情（脱敏：不留打印机地址等敏感字段） */
  detail: string;
  /** 操作人身份快照（工号或姓名） */
  operator: string;
  /** 操作所处门店（可选） */
  storeId?: string;
}

const STORAGE_KEY = "pos_local_audit";
const MAX_ENTRIES = 100;

/** localStorage 不可用时的内存兜底（浏览器隐私模式 / 主进程禁存储） */
let memoryFallback: LocalAuditEntry[] | null = null;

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

/** 追加一条本机操作记录，返回当前完整列表（新→旧） */
export function appendLocalAudit(
  entry: Omit<LocalAuditEntry, "at"> & { at?: string },
): LocalAuditEntry[] {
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

/** 读取本机操作记录（新→旧） */
export function listLocalAudit(): LocalAuditEntry[] {
  return [...read()].reverse();
}

/** 清空本机操作记录；清空动作本身留一条系统记录，避免掩盖痕迹 */
export function clearLocalAudit(operator: string): LocalAuditEntry[] {
  write([]);
  return appendLocalAudit({ action: "清空本机操作留痕", detail: "此前记录已删除", operator });
}
