import { z } from "zod";
import {
  PRINT_DEVICE_ROLES,
  PRINT_DEVICE_STATUSES,
  PRINT_JOB_REF_TYPES,
  PRINT_JOB_STATUSES,
  PRINT_JOB_TYPES,
  PRINT_PAPER_WIDTHS,
  PRINT_TRANSPORTS,
} from "../constants/print.js";
import { pageQuerySchema } from "./api.js";

const alignSchema = z.enum(["left", "center", "right"]);

/** 打印行：服务端渲染好的行 + 少量样式字段（客户端薄，口径唯一在服务端） */
export const printLineSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    text: z.string(),
    align: alignSchema.optional(),
    bold: z.boolean().optional(),
    /** normal=常规；large=倍宽；double=2×2 大号（店名/桌号/合计） */
    size: z.enum(["normal", "large", "double"]).optional(),
  }),
  z.object({
    type: z.literal("divider"),
    char: z.string().length(1).optional(),
  }),
  z.object({
    type: z.literal("feed"),
    lines: z.number().int().min(1).max(10).optional(),
  }),
  z.object({
    type: z.literal("qr"),
    data: z.string().min(1),
  }),
]);
export type PrintLine = z.infer<typeof printLineSchema>;

/** 打印载荷：整张单据的打印指令集合；纸宽随任务下发 */
export const printPayloadSchema = z.object({
  paperWidth: z.union([z.literal(58), z.literal(80)]),
  lines: z.array(printLineSchema).min(1, "打印内容不能为空"),
  cut: z.boolean().optional(),
  openDrawer: z.boolean().optional(),
  /** 可选覆盖编码（默认 GB18030），供特殊机型调试 */
  encoding: z.string().optional(),
});
export type PrintPayload = z.infer<typeof printPayloadSchema>;

/** 打印设备（凭证不回显，仅注册时一次性下发） */
export const printDeviceSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  name: z.string(),
  role: z.enum(PRINT_DEVICE_ROLES),
  transport: z.enum(PRINT_TRANSPORTS),
  address: z.string().nullable(),
  paperWidth: z.union([z.literal(58), z.literal(80)]),
  status: z.enum(PRINT_DEVICE_STATUSES),
  lastSeenAt: z.string().nullable(),
  createdAt: z.string(),
});
export type PrintDevice = z.infer<typeof printDeviceSchema>;

/** 打印任务（服务端唯一权威队列） */
export const printJobSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  deviceId: z.string().nullable(),
  jobType: z.enum(PRINT_JOB_TYPES),
  refType: z.enum(PRINT_JOB_REF_TYPES),
  refId: z.string(),
  idemKey: z.string(),
  payload: printPayloadSchema,
  status: z.enum(PRINT_JOB_STATUSES),
  attempts: z.number().int(),
  printedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type PrintJob = z.infer<typeof printJobSchema>;

/** 设备心跳上报：在线/缺纸/错误状态，前台可预警 */
export const printHeartbeatSchema = z.object({
  status: z.enum(PRINT_DEVICE_STATUSES),
  errorMessage: z.string().max(200).optional(),
});
export type PrintHeartbeatInput = z.infer<typeof printHeartbeatSchema>;

/** 任务回执：PRINTED 为终态；FAILED 由服务端决定退避重试或 DEAD */
export const ackPrintJobSchema = z.object({
  status: z.enum(["PRINTED", "FAILED"]),
  errorCode: z.string().max(64).optional(),
  errorMessage: z.string().max(200).optional(),
});
export type AckPrintJobInput = z.infer<typeof ackPrintJobSchema>;

/** 补拉未确认任务查询（断线重连补拉不丢单） */
export const pendingPrintJobsQuerySchema = z.object({
  deviceId: z.string().min(1).optional(),
});
export type PendingPrintJobsQuery = z.infer<typeof pendingPrintJobsQuerySchema>;

/** 打印历史查询（门店管理层/财务/超管） */
export const listPrintJobsQuerySchema = pageQuerySchema.extend({
  storeId: z.string().uuid().optional(),
  refId: z.string().optional(),
  status: z.enum(PRINT_JOB_STATUSES).optional(),
});
export type ListPrintJobsQuery = z.infer<typeof listPrintJobsQuerySchema>;

export { PRINT_PAPER_WIDTHS };
