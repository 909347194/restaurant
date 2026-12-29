import { z } from "zod";
import { ORDER_DINE_TYPES, ORDER_SOURCES, PAYMENT_METHODS } from "../constants/order.js";
import { SETTLEMENT_ACTION, SETTLEMENT_STATUS } from "../constants/settlement.js";
import { pageQuerySchema } from "./api.js";
import { writeSourceSchema } from "./source.js";

/** 真实日历日校验：与报表日报同口径（挡 2026-02-30 这类被 JS 规整的伪日期）。 */
export const bizDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式须为 YYYY-MM-DD")
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, "日期不存在");

const settlementStatusSchema = z.enum([SETTLEMENT_STATUS.OPEN, SETTLEMENT_STATUS.LOCKED]);
const settlementActionSchema = z.enum([SETTLEMENT_ACTION.LOCK, SETTLEMENT_ACTION.UNLOCK]);

/** 审计事件 */
export const settlementEventSchema = z.object({
  id: z.string(),
  action: settlementActionSchema,
  reason: z.string().nullable(),
  actorId: z.string().nullable(),
  actorName: z.string().nullable(),
  /** 写操作来源端（web 店外兜底 / desktop-workbench 店内主写 / system） */
  source: writeSourceSchema,
  createdAt: z.string(),
});
export type SettlementEvent = z.infer<typeof settlementEventSchema>;

/** 当日汇总：复用资金日报口径（金额整数分由后端计算，单位为元）。 */
export const settlementSummarySchema = z.object({
  orderCount: z.number().int(),
  grossAmount: z.number(),
  refundAmount: z.number(),
  discountAmount: z.number(),
  netAmount: z.number(),
  adjustmentCount: z.number().int(),
});
export type SettlementSummary = z.infer<typeof settlementSummarySchema>;

/** 日结单 */
export const settlementSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  storeName: z.string().optional(),
  bizDate: z.string(),
  status: settlementStatusSchema,
  lockedAt: z.string().nullable(),
  lockedBy: z.string().nullable(),
  lockedByName: z.string().nullable(),
  unlockedAt: z.string().nullable(),
  unlockedBy: z.string().nullable(),
  unlockedByName: z.string().nullable(),
  unlockReason: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** 详情接口带出的审计链与当日汇总；列表接口不带 */
  events: z.array(settlementEventSchema).optional(),
  summary: settlementSummarySchema.optional(),
});
export type Settlement = z.infer<typeof settlementSchema>;

/** 列表查询：门店 + 日期区间 + 状态 */
export const listSettlementsQuerySchema = pageQuerySchema.extend({
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  from: bizDateSchema.optional(),
  to: bizDateSchema.optional(),
  status: settlementStatusSchema.optional(),
});
export type ListSettlementsQuery = z.infer<typeof listSettlementsQuerySchema>;

/** 锁定：门店 + 业务日；说明可选（审计留痕） */
export const lockSettlementSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  bizDate: bizDateSchema,
  note: z.string().trim().max(200).optional(),
});
export type LockSettlementInput = z.infer<typeof lockSettlementSchema>;

/** 反结：原因必填 */
export const unlockSettlementSchema = z.object({
  reason: z.string().trim().min(1, "请填写反结原因").max(200),
});
export type UnlockSettlementInput = z.infer<typeof unlockSettlementSchema>;

/**
 * 前厅今日日结锁定状态（最小只读契约）：
 * 普通收银员没有 settlement:read（会看到金额/审计），因此单独提供只含锁定状态与操作人摘要的接口，
 * 供收银台常驻横幅与写入口前置拦截使用；数据范围由服务端 assertStoreInScope 强制校验。
 */
export const todaySettlementLockQuerySchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
});
export type TodaySettlementLockQuery = z.infer<typeof todaySettlementLockQuerySchema>;

export const todaySettlementLockSchema = z.object({
  storeId: z.string(),
  bizDate: z.string(),
  locked: z.boolean(),
  lockedAt: z.string().nullable(),
  lockedByName: z.string().nullable(),
});
export type TodaySettlementLock = z.infer<typeof todaySettlementLockSchema>;

// ---------- 日结对账清单（轻量对账：收款流水 vs 渠道账单人工核对） ----------

/**
 * 对账清单查询：单店 × 单一北京自然日。
 * 收录口径与日结单 / 资金日报一致：按订单业务归属日（下单北京自然日）收录已收款订单
 * （PAID / PREPARING / COMPLETED），跨日收款单仍归属下单日，保证与日结汇总能对上。
 */
export const reconciliationQuerySchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  bizDate: bizDateSchema,
});
export type ReconciliationQuery = z.infer<typeof reconciliationQuerySchema>;

/** 对账明细行：一笔已收款订单一行 */
export const reconciliationRowSchema = z.object({
  orderId: z.string(),
  orderNo: z.string(),
  storeId: z.string(),
  paidAt: z.string().nullable(),
  paymentMethod: z.enum(PAYMENT_METHODS).nullable(),
  dineType: z.enum(ORDER_DINE_TYPES),
  tableNo: z.string().nullable(),
  source: z.enum(ORDER_SOURCES),
  /** 订单应收（订单金额） */
  totalAmount: z.number(),
  /** 实收（现金可能大于应收，找零另列；非现金=应收） */
  receivedAmount: z.number().nullable(),
  changeAmount: z.number().nullable(),
  /** 渠道交易流水号；现金或未登记为 null */
  channelTxnNo: z.string().nullable(),
  /** 该笔属于渠道收款（requiresChannelTxn）但未登记流水号 → 对账时无法逐笔核对，需要补录 */
  missingChannelTxn: z.boolean(),
  paidByName: z.string().nullable(),
});

/** 按支付方式汇总（对账时的分组小计，金额口径 = 订单应收 totalAmount） */
export const reconciliationMethodSummarySchema = z.object({
  paymentMethod: z.enum(PAYMENT_METHODS),
  orderCount: z.number().int(),
  totalAmount: z.number(),
  receivedAmount: z.number(),
  missingChannelTxnCount: z.number().int(),
});

export const reconciliationSummarySchema = z.object({
  orderCount: z.number().int(),
  totalAmount: z.number(),
  receivedAmount: z.number(),
  missingChannelTxnCount: z.number().int(),
  byMethod: z.array(reconciliationMethodSummarySchema),
});

export const reconciliationReportSchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  bizDate: z.string(),
  settlementStatus: z.enum([SETTLEMENT_STATUS.OPEN, SETTLEMENT_STATUS.LOCKED]),
  lockedAt: z.string().nullable(),
  lockedByName: z.string().nullable(),
  /** 口径：按订单业务归属日（下单北京自然日）收录已收款订单，与日结单/资金日报同一取数口径 */
  rows: z.array(reconciliationRowSchema),
  summary: reconciliationSummarySchema,
});
export type ReconciliationRow = z.infer<typeof reconciliationRowSchema>;
export type ReconciliationMethodSummary = z.infer<typeof reconciliationMethodSummarySchema>;
export type ReconciliationSummary = z.infer<typeof reconciliationSummarySchema>;
export type ReconciliationReport = z.infer<typeof reconciliationReportSchema>;
