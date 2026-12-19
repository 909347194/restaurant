/**
 * 打印桥常量（D8）：云端任务派发 + 门店打印桥执行。
 * 任务状态机 PENDING → SENT → PRINTED；失败可恢复重试有上限，超限 DEAD。
 */

/** 打印机角色（路由用）：后厨单 / 顾客小票 / 交班单 */
export const PRINT_DEVICE_ROLES = ["KOT", "RECEIPT", "SHIFT"] as const;
export type PrintDeviceRole = (typeof PRINT_DEVICE_ROLES)[number];

export const PRINT_DEVICE_ROLE_LABELS: Record<PrintDeviceRole, string> = {
  KOT: "后厨单",
  RECEIPT: "顾客小票",
  SHIFT: "交班单",
};

/** 打印传输方式：网口（TCP 9100）/ USB / 串口 */
export const PRINT_TRANSPORTS = ["USB", "NETWORK", "SERIAL"] as const;
export type PrintTransport = (typeof PRINT_TRANSPORTS)[number];

export const PRINT_TRANSPORT_LABELS: Record<PrintTransport, string> = {
  NETWORK: "网口",
  USB: "USB",
  SERIAL: "串口",
};

/** 设备在线状态：前台可预警「后厨机缺纸」 */
export const PRINT_DEVICE_STATUSES = ["ONLINE", "OFFLINE", "NO_PAPER", "ERROR"] as const;
export type PrintDeviceStatus = (typeof PRINT_DEVICE_STATUSES)[number];

export const PRINT_DEVICE_STATUS_LABELS: Record<PrintDeviceStatus, string> = {
  ONLINE: "在线",
  OFFLINE: "离线",
  NO_PAPER: "缺纸",
  ERROR: "异常",
};

/** 打印任务类型（单据双链路：后厨单不打金额、小票含金额与收款审计） */
export const PRINT_JOB_TYPES = ["KOT", "RECEIPT", "SHIFT_REPORT"] as const;
export type PrintJobType = (typeof PRINT_JOB_TYPES)[number];

export const PRINT_JOB_TYPE_LABELS: Record<PrintJobType, string> = {
  KOT: "后厨单",
  RECEIPT: "顾客小票",
  SHIFT_REPORT: "交班单",
};

/** 任务关联业务单据类型 */
export const PRINT_JOB_REF_TYPES = ["ORDER", "CASH_SHIFT_REPORT"] as const;
export type PrintJobRefType = (typeof PRINT_JOB_REF_TYPES)[number];

/** 任务状态机：服务端唯一权威队列，状态不删改 */
export const PRINT_JOB_STATUSES = ["PENDING", "SENT", "PRINTED", "FAILED", "DEAD"] as const;
export type PrintJobStatus = (typeof PRINT_JOB_STATUSES)[number];

export const PRINT_JOB_STATUS_LABELS: Record<PrintJobStatus, string> = {
  PENDING: "待发送",
  SENT: "已发送",
  PRINTED: "已打印",
  FAILED: "失败待重试",
  DEAD: "死信",
};

/** 纸宽档位（58mm / 80mm 热敏） */
export const PRINT_PAPER_WIDTHS = [58, 80] as const;
export type PrintPaperWidth = (typeof PRINT_PAPER_WIDTHS)[number];

/** 打印文本编码：中文热敏机实测走 GB18030（S4 验收项） */
export const PRINT_DEFAULT_ENCODING = "gb18030";

/** 重试策略：指数退避、有上限，超限转 DEAD 人工告警 */
export const PRINT_RETRY_POLICY = {
  /** 单任务最大尝试次数 */
  maxAttempts: 5,
  /** 首次退避间隔（毫秒） */
  baseDelayMs: 1_000,
  /** 退避上限（毫秒） */
  maxDelayMs: 30_000,
} as const;

/** 设备心跳周期（毫秒） */
export const PRINT_HEARTBEAT_INTERVAL_MS = 30_000;

/** Socket.IO 事件名：设备凭证握手入 store:{storeId} 房间，服务端推 print:job，客户端回 print:ack */
export const PRINT_SOCKET_EVENTS = {
  JOB: "print:job",
  ACK: "print:ack",
} as const;

/** 设备凭证认证头（设备身份，非员工 JWT；服务端注册时一次性下发，客户端加密落盘） */
export const PRINT_DEVICE_AUTH_HEADERS = {
  id: "x-device-id",
  secret: "x-device-secret",
} as const;

/** 打印桥 API 路径（挂在 /api/v1 下） */
export const PRINT_API_PATHS = {
  heartbeat: (deviceId: string) => `/print/devices/${deviceId}/heartbeat`,
  pendingJobs: "/print/jobs/pending",
  ack: (jobId: string) => `/print/jobs/${jobId}/ack`,
  reprint: (jobId: string) => `/print/jobs/${jobId}/reprint`,
  jobs: "/print/jobs",
} as const;
