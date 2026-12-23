/**
 * 打印链路 wire 契约（desktop 侧，对齐云端 print 模块 Socket.IO 协议）：
 * 云端 print 模块与 shared 契约由后端线维护，desktop 这里只固化「线上传输的那部分」，
 * 避免两端并行开发时被共享包版本卡住；待云端 shared 稳定后可直接改为引用 @restaurant/shared。
 *
 * 协议要点（与后端 print.service 状态机一致）：
 * - 握手：Socket auth.token = `Bearer <员工 access token>`；连上后服务端回 socket:ready；
 * - 注册：print:client:register { clientId, storeId, printerCodes? } → ack { ok, dispatched }，
 *   服务端把本店 PENDING 任务原子置 SENT 并逐条 emit 给本连接（重连补发）；
 * - 下发：print:task:dispatch { taskNo, storeId, printerId, printerCode, kind, host, port, profile,
 *   templateId, data, attempt }；
 * - 回执：print:task:ack { taskNo, result, reason? }，result ∈ PRINTED / FAILED_BEFORE_PRINT / UNKNOWN_AFTER_SEND。
 */
import { z } from "zod";

export const BRIDGE_SOCKET_EVENTS = Object.freeze({
  /** 服务端鉴权通过并加入 Room 后回推 */
  READY: "socket:ready",
  /** 云端 → 门店：下发打印任务 */
  PRINT_TASK_DISPATCH: "print:task:dispatch",
  /** 云端 → 本店：有待打任务提示（跨实例/多机），收到后重新注册拉取 PENDING；不携带任务数据 */
  PRINT_TASK_HINT: "print:task:hint",
  /** 门店 → 云端：注册打印客户端（触发重连补发） */
  REGISTER_PRINT_CLIENT: "print:client:register",
  /** 门店 → 云端：打印结果回执（按 taskNo 幂等） */
  PRINT_TASK_ACK: "print:task:ack",
} as const);

/** 门店回执结果：L2 之前失败可重试；L2 之后无回执只能 UNKNOWN。 */
export const PRINT_ACK_RESULT = Object.freeze({
  /** 已出纸成功 */
  PRINTED: "PRINTED",
  /** 数据交给打印机之前失败（未绑定/离线/缺纸/开盖/模板未知）——云端回 PENDING 自动重试 */
  FAILED_BEFORE_PRINT: "FAILED_BEFORE_PRINT",
  /** 数据已发出但无法确认是否出纸——禁止自动重试，待人工确认补打 */
  UNKNOWN_AFTER_SEND: "UNKNOWN_AFTER_SEND",
} as const);
export type PrintAckResult = (typeof PRINT_ACK_RESULT)[keyof typeof PRINT_ACK_RESULT];

export const PRINT_ACK_RESULT_LABELS: Readonly<Record<PrintAckResult, string>> = Object.freeze({
  PRINTED: "已打印",
  FAILED_BEFORE_PRINT: "发出前失败",
  UNKNOWN_AFTER_SEND: "结果未知",
});

export const PRINT_PRINTER_KIND = Object.freeze({
  FRONT: "FRONT",
  KITCHEN: "KITCHEN",
  LABEL: "LABEL",
} as const);
export type PrintPrinterKind = (typeof PRINT_PRINTER_KIND)[keyof typeof PRINT_PRINTER_KIND];

export const PRINT_PRINTER_KIND_LABELS: Readonly<Record<PrintPrinterKind, string>> = Object.freeze({
  FRONT: "前台小票机",
  KITCHEN: "后厨厨单",
  LABEL: "标签机",
});

export const printDispatchPayloadSchema = z.object({
  taskNo: z.string().min(1),
  storeId: z.string(),
  printerId: z.string(),
  printerCode: z.string().min(1),
  kind: z.enum([PRINT_PRINTER_KIND.FRONT, PRINT_PRINTER_KIND.KITCHEN, PRINT_PRINTER_KIND.LABEL]),
  host: z.string().nullable(),
  port: z.number().nullable(),
  profile: z.string().nullable(),
  templateId: z.string().min(1),
  data: z.record(z.unknown()),
  attempt: z.number().int(),
});
export type PrintDispatchPayload = z.infer<typeof printDispatchPayloadSchema>;

export const printAckPayloadSchema = z.object({
  taskNo: z.string().min(1),
  result: z.enum([
    PRINT_ACK_RESULT.PRINTED,
    PRINT_ACK_RESULT.FAILED_BEFORE_PRINT,
    PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND,
  ]),
  reason: z.string().max(200).optional(),
});
export type PrintAckPayload = z.infer<typeof printAckPayloadSchema>;

export interface RegisterPrintClientResult {
  ok: boolean;
  dispatched: number;
}
