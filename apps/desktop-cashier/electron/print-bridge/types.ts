/**
 * 打印驱动自研接口（驱动隔离）：
 * 上层任务消费只依赖 PrintDriver，底层 retail-print-kit 可无痛替换为
 * node-thermal-printer / escpos 而不动消费逻辑。
 */
import type { PrintDocument } from "./document";

export type DriverErrorCode =
  | "NOT_CONFIGURED"
  | "INVALID_PAYLOAD"
  | "UNSUPPORTED"
  | "OFFLINE"
  | "TIMEOUT"
  | "PAPER_OUT"
  | "COVER_OPEN"
  | "UNKNOWN";

/**
 * 失败阶段决定云端状态机怎么走（对应后端 L2/L3 语义）：
 * - before-send：数据还没交给打印机（连接失败/缺纸/开盖/未配置），可安全让云端重试；
 * - after-send：字节已写出但拿不到出纸确认，只能报「结果未知」，绝不自动重试。
 */
export type DriverErrorStage = "before-send" | "after-send";

export class PrintDriverError extends Error {
  readonly code: DriverErrorCode;
  readonly stage: DriverErrorStage;

  constructor(code: DriverErrorCode, message: string, stage: DriverErrorStage = "before-send") {
    super(message);
    this.name = "PrintDriverError";
    this.code = code;
    this.stage = stage;
  }
}

export interface DriverStatus {
  /** 设备可达且无不可恢复错误 */
  online: boolean;
  paperOut: boolean;
  coverOpen: boolean;
  error: string | null;
  /** 机型 profile 是否支持 ESC/POS 状态查询（不支持时只能做连通性探测） */
  supportedStatus: boolean;
  checkedAt: number;
}

export interface PrintDriver {
  readonly name: string;
  print(document: PrintDocument): Promise<void>;
  status(): Promise<DriverStatus>;
}

const PAPER_OUT_PATTERN = /paper|缺纸|paper.?end/i;
const COVER_PATTERN = /cover|open|开盖/i;
const TIMEOUT_PATTERN = /timeout|timed out|etimedout/i;
const OFFLINE_PATTERN =
  /econnrefused|econnreset|enotfound|eai_again|ehostunreach|enetunreach|epipe|not found|no such device|disconnect|libusb|usb/i;

/**
 * 把底层驱动的异常收敛为统一的错误分类。
 * 默认按 before-send 处理（连接阶段失败可安全重试）；写入阶段的异常由驱动显式标 after-send。
 */
export function toDriverError(err: unknown, defaultStage: DriverErrorStage = "before-send"): PrintDriverError {
  if (err instanceof PrintDriverError) return err;
  const message = err instanceof Error ? err.message : String(err);
  if (PAPER_OUT_PATTERN.test(message)) return new PrintDriverError("PAPER_OUT", `打印机缺纸：${message}`, defaultStage);
  if (COVER_PATTERN.test(message)) return new PrintDriverError("COVER_OPEN", `打印机开盖：${message}`, defaultStage);
  if (TIMEOUT_PATTERN.test(message)) return new PrintDriverError("TIMEOUT", `打印机响应超时：${message}`, defaultStage);
  if (OFFLINE_PATTERN.test(message)) return new PrintDriverError("OFFLINE", `打印机离线：${message}`, defaultStage);
  return new PrintDriverError("UNKNOWN", message || "打印失败", defaultStage);
}

/** 打印桥依赖的最小会话能力（由 AuthSession 实现；测试可注入假实现） */
export interface BridgeAuth {
  isAuthenticated(): boolean;
  getAccessToken(): Promise<string | null>;
  getIdentity(): Promise<{ storeId: string | null; name: string } | null>;
  invalidateAccessToken(): void;
  onChange(listener: () => void): () => void;
}
