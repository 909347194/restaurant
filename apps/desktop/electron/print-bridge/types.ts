/**
 * 打印驱动自研接口（§5.3 驱动隔离）：
 * 上层任务消费只依赖 PrintDriver，底层 retail-print-kit 可无痛替换为
 * node-thermal-printer / escpos 而不动消费逻辑。
 */
import type { PrintPayload } from "@restaurant/shared";

export type DriverErrorCode =
  | "NOT_CONFIGURED"
  | "INVALID_PAYLOAD"
  | "UNSUPPORTED"
  | "OFFLINE"
  | "TIMEOUT"
  | "PAPER_OUT"
  | "COVER_OPEN"
  | "UNKNOWN";

/** 可恢复错误（缺纸/掉线/开盖/超时）走指数退避重试；其余直接 FAILED 交服务端判 DEAD */
export class PrintDriverError extends Error {
  readonly code: DriverErrorCode;
  readonly recoverable: boolean;

  constructor(code: DriverErrorCode, message: string, recoverable?: boolean) {
    super(message);
    this.name = "PrintDriverError";
    this.code = code;
    this.recoverable = recoverable ?? isRecoverableCode(code);
  }
}

export function isRecoverableCode(code: DriverErrorCode): boolean {
  return code === "OFFLINE" || code === "TIMEOUT" || code === "PAPER_OUT" || code === "COVER_OPEN";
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
  print(payload: PrintPayload): Promise<void>;
  status(): Promise<DriverStatus>;
}

const PAPER_OUT_PATTERN = /paper|缺纸|paper.?end/i;
const COVER_PATTERN = /cover|open|开盖/i;
const TIMEOUT_PATTERN = /timeout|timed out|etimedout/i;
const OFFLINE_PATTERN =
  /econnrefused|econnreset|enotfound|eai_again|ehostunreach|enetunreach|epipe|not found|no such device|disconnect|libusb|usb/i;

/** 把底层驱动的异常收敛为统一的错误分类，供任务消费决定重试还是失败 */
export function toDriverError(err: unknown): PrintDriverError {
  if (err instanceof PrintDriverError) return err;
  const message = err instanceof Error ? err.message : String(err);
  if (PAPER_OUT_PATTERN.test(message)) return new PrintDriverError("PAPER_OUT", `打印机缺纸：${message}`);
  if (COVER_PATTERN.test(message)) return new PrintDriverError("COVER_OPEN", `打印机开盖：${message}`);
  if (TIMEOUT_PATTERN.test(message)) return new PrintDriverError("TIMEOUT", `打印机响应超时：${message}`);
  if (OFFLINE_PATTERN.test(message)) return new PrintDriverError("OFFLINE", `打印机离线：${message}`);
  // 未知异常按可恢复处理（网络抖动等偶发问题），由重试上限兜底转 DEAD
  return new PrintDriverError("UNKNOWN", message || "打印失败", true);
}
