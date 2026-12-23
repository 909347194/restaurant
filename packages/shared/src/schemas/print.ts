import { z } from "zod";
import {
  PRINT_ACK_RESULT,
  PRINT_BIZ_TYPE,
  PRINT_COPIES_MAX,
  PRINT_COPIES_MIN,
  PRINT_DEVICE_ROLES,
  PRINT_DEVICE_STATUSES,
  PRINT_JOB_REF_TYPES,
  PRINT_JOB_STATUSES,
  PRINT_JOB_TYPES,
  PRINT_PAPER_WIDTHS,
  PRINT_PRINTER_KIND,
  PRINT_PRINTER_STATUS,
  PRINT_RESOLVE_DECISION,
  PRINT_TASK_STATUS,
  PRINT_TRANSPORTS,
} from "../constants/print.js";
import { writeSourceSchema } from "./source.js";
import { pageQuerySchema } from "./api.js";

// ==================== 任务层 schema：云端权威 + 店外管理端 ====================

// ---------- 打印设备 ----------

export const createPrinterSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  code: z.string().trim().min(1, "设备编码不能为空").max(40),
  name: z.string().trim().min(1, "设备名称不能为空").max(64),
  kind: z.enum([PRINT_PRINTER_KIND.FRONT, PRINT_PRINTER_KIND.KITCHEN, PRINT_PRINTER_KIND.LABEL]),
  host: z.string().trim().max(128).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  profile: z.string().trim().max(40).optional(),
  clientId: z.string().trim().max(64).optional(),
});
export type CreatePrinterInput = z.infer<typeof createPrinterSchema>;

export const updatePrinterSchema = createPrinterSchema
  .omit({ storeId: true })
  .partial()
  .extend({
    id: z.string().uuid("设备 ID 须为 UUID"),
    status: z.enum([PRINT_PRINTER_STATUS.ENABLED, PRINT_PRINTER_STATUS.DISABLED]).optional(),
  });
export type UpdatePrinterInput = z.infer<typeof updatePrinterSchema>;

export const printerSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  storeName: z.string().optional(),
  code: z.string(),
  name: z.string(),
  kind: z.enum([PRINT_PRINTER_KIND.FRONT, PRINT_PRINTER_KIND.KITCHEN, PRINT_PRINTER_KIND.LABEL]),
  host: z.string().nullable(),
  port: z.number().nullable(),
  profile: z.string().nullable(),
  clientId: z.string().nullable(),
  status: z.enum([PRINT_PRINTER_STATUS.ENABLED, PRINT_PRINTER_STATUS.DISABLED]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PrintPrinter = z.infer<typeof printerSchema>;

export const listPrintersQuerySchema = pageQuerySchema.extend({
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  kind: z
    .enum([PRINT_PRINTER_KIND.FRONT, PRINT_PRINTER_KIND.KITCHEN, PRINT_PRINTER_KIND.LABEL])
    .optional(),
});
export type ListPrintersQuery = z.infer<typeof listPrintersQuerySchema>;

// ---------- 打印内容（小票模板）配置 ----------

/** 打印内容配置保存入参：整份覆盖保存（门店级），字段口径见 PRINT_CONTENT_DEFAULTS */
export const updatePrintContentSettingsSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  headerNote: z.string().trim().max(120, "抬头附注不超过 120 字"),
  receiptFooter: z.string().trim().max(120, "结账单页脚不超过 120 字"),
  kitchenFooter: z.string().trim().max(120, "后厨单页脚不超过 120 字"),
  receiptCopies: z
    .number()
    .int("打印份数须为整数")
    .min(PRINT_COPIES_MIN, "打印份数至少 1 份")
    .max(PRINT_COPIES_MAX, "打印份数最多 3 份"),
  kitchenCopies: z
    .number()
    .int("打印份数须为整数")
    .min(PRINT_COPIES_MIN, "打印份数至少 1 份")
    .max(PRINT_COPIES_MAX, "打印份数最多 3 份"),
  addTicketEnabled: z.boolean(),
  voidTicketEnabled: z.boolean(),
  precheckEnabled: z.boolean(),
  tableTicketEnabled: z.boolean(),
});
export type UpdatePrintContentSettingsInput = z.infer<typeof updatePrintContentSettingsSchema>;
export const printContentSettingsSchema = updatePrintContentSettingsSchema.omit({ storeId: true });

// ---------- 分厨路由规则（分类 / 单品 → 后厨档口打印机） ----------

export const printRoutingRuleInputSchema = z.discriminatedUnion("scope", [
  z.object({
    scope: z.literal("CATEGORY"),
    categoryId: z.string().uuid("分类 ID 须为 UUID"),
    printerId: z.string().uuid("打印机 ID 须为 UUID"),
  }),
  z.object({
    scope: z.literal("GOODS"),
    goodsId: z.string().uuid("商品 ID 须为 UUID"),
    printerId: z.string().uuid("打印机 ID 须为 UUID"),
  }),
]);
export type PrintRoutingRuleInput = z.infer<typeof printRoutingRuleInputSchema>;

/** 整店覆盖保存分厨路由：提交本店完整规则列表（空数组 = 全部走默认后厨机） */
export const updatePrintRoutingSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  rules: z.array(printRoutingRuleInputSchema).max(500, "规则数量过多"),
});
export type UpdatePrintRoutingInput = z.infer<typeof updatePrintRoutingSchema>;

export const printRoutingRuleSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  scope: z.enum(["CATEGORY", "GOODS"]),
  categoryId: z.string().nullable(),
  goodsId: z.string().nullable(),
  printerId: z.string(),
  printerCode: z.string().optional(),
  printerName: z.string().optional(),
  categoryName: z.string().optional(),
  goodsName: z.string().optional(),
  createdAt: z.string(),
});
export type PrintRoutingRule = z.infer<typeof printRoutingRuleSchema>;

// ---------- 打印任务 ----------

/** 创建打印任务入参：由业务事件或管理端补打调用；bizNo 为业务单号。 */
export const createPrintTaskSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  printerId: z.string().uuid("打印机 ID 须为 UUID"),
  bizType: z.enum([
    PRINT_BIZ_TYPE.RECEIPT,
    PRINT_BIZ_TYPE.KITCHEN,
    PRINT_BIZ_TYPE.REFUND,
    PRINT_BIZ_TYPE.SHIFT,
    PRINT_BIZ_TYPE.OTHER,
  ]),
  bizNo: z.string().trim().min(1, "业务单号不能为空").max(48),
  templateId: z.string().trim().min(1, "模板 ID 不能为空").max(64),
  /** 打印数据（模板占位符的值），云端只存不渲染，渲染在门店端同源完成 */
  payload: z.record(z.unknown()).default({}),
});
export type CreatePrintTaskInput = z.infer<typeof createPrintTaskSchema>;

const printTaskStatusSchema = z.enum([
  PRINT_TASK_STATUS.PENDING,
  PRINT_TASK_STATUS.SENT,
  PRINT_TASK_STATUS.PRINTED,
  PRINT_TASK_STATUS.UNKNOWN,
  PRINT_TASK_STATUS.FAILED,
]);
const printBizTypeSchema = z.enum([
  PRINT_BIZ_TYPE.RECEIPT,
  PRINT_BIZ_TYPE.KITCHEN,
  PRINT_BIZ_TYPE.REFUND,
  PRINT_BIZ_TYPE.SHIFT,
  PRINT_BIZ_TYPE.OTHER,
]);

/** 状态流转审计点 */
export const printTaskEventSchema = z.object({
  id: z.string(),
  fromStatus: printTaskStatusSchema.nullable(),
  toStatus: printTaskStatusSchema,
  reason: z.string().nullable(),
  actor: z.string().nullable(),
  /** 写操作来源端（desktop-workbench 人工确认/补打 / web 总部兜底 / system 自动流转） */
  source: writeSourceSchema,
  createdAt: z.string(),
});
export type PrintTaskEvent = z.infer<typeof printTaskEventSchema>;

export const printTaskSchema = z.object({
  id: z.string(),
  taskNo: z.string(),
  storeId: z.string(),
  storeName: z.string().optional(),
  printerId: z.string(),
  printerName: z.string().optional(),
  bizType: printBizTypeSchema,
  bizNo: z.string(),
  templateId: z.string(),
  payload: z.record(z.unknown()),
  status: printTaskStatusSchema,
  attempt: z.number().int(),
  retryCount: z.number().int(),
  rootTaskId: z.string().nullable(),
  lastError: z.string().nullable(),
  dispatchedAt: z.string().nullable(),
  ackAt: z.string().nullable(),
  printedAt: z.string().nullable(),
  operatorName: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  events: z.array(printTaskEventSchema).optional(),
});
export type PrintTask = z.infer<typeof printTaskSchema>;

export const listPrintTasksQuerySchema = pageQuerySchema.extend({
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  status: printTaskStatusSchema.optional(),
  bizNo: z.string().trim().max(48).optional(),
});
export type ListPrintTasksQuery = z.infer<typeof listPrintTasksQuerySchema>;

/** 人工确认结果未知任务：决策 + 必填说明（审计留痕） */
export const resolveTaskSchema = z.object({
  decision: z.enum([PRINT_RESOLVE_DECISION.PRINTED, PRINT_RESOLVE_DECISION.FAILED]),
  note: z.string().trim().min(1, "请填写确认说明").max(200),
});
export type ResolveTaskInput = z.infer<typeof resolveTaskSchema>;

/** 补打审批：可选说明；生成新任务而非复用 task_no */
export const reprintTaskSchema = z.object({
  note: z.string().trim().max(200).optional(),
});
export type ReprintTaskInput = z.infer<typeof reprintTaskSchema>;

// ---------- Socket 下发与回执（任务层） ----------

/** 服务端 → 门店桌面端：下发打印任务（payload 为模板数据，不含 ESC/POS 字节） */
export const printDispatchPayloadSchema = z.object({
  taskNo: z.string(),
  storeId: z.string(),
  printerId: z.string(),
  printerCode: z.string(),
  kind: z.enum([PRINT_PRINTER_KIND.FRONT, PRINT_PRINTER_KIND.KITCHEN, PRINT_PRINTER_KIND.LABEL]),
  host: z.string().nullable(),
  port: z.number().nullable(),
  profile: z.string().nullable(),
  templateId: z.string(),
  data: z.record(z.unknown()),
  attempt: z.number().int(),
});
export type PrintDispatchPayload = z.infer<typeof printDispatchPayloadSchema>;

/** 门店桌面端 → 服务端：打印结果回执（L3，按 taskNo 幂等） */
export const printAckPayloadSchema = z.object({
  taskNo: z.string().min(1, "taskNo 不能为空"),
  result: z.enum([
    PRINT_ACK_RESULT.PRINTED,
    PRINT_ACK_RESULT.FAILED_BEFORE_PRINT,
    PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND,
  ]),
  reason: z.string().max(200).optional(),
});
export type PrintAckPayload = z.infer<typeof printAckPayloadSchema>;

/** 桌面端注册：上报 client_id 与其管理的打印机，服务端返回待下发的 PENDING 任务列表 */
export const registerPrintClientSchema = z.object({
  clientId: z.string().trim().min(1, "客户端标识不能为空").max(64),
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  printerCodes: z.array(z.string().max(40)).optional(),
});
export type RegisterPrintClientInput = z.infer<typeof registerPrintClientSchema>;

// ==================== 执行层 schema：店内 desktop 打印桥 ====================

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

/** 门店执行面任务（desktop 打印桥视角），状态以服务端任务层为权威 */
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

/** 任务回执：PRINTED 为终态；FAILED 由服务端决定退避重试或转结果未知 */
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
