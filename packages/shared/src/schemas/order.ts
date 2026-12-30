import { z } from "zod";
import {
  KDS_TICKET_STATUSES,
  ORDER_DINE_TYPES,
  ORDER_SOURCES,
  ORDER_STATUSES,
  ORDER_TARGET_STATUSES,
  PAYMENT_METHODS,
} from "../constants/order.js";
import { pageQuerySchema } from "./api.js";
import { employeeNoSchema, fundPinSchema } from "./employee.js";
import { modifierSnapshotSchema } from "./goods-option.js";
import { orderAdjustmentSchema } from "./order-adjustment.js";

/** 订单行入参：指定门店商品 + 数量或重量；金额由后端按门店售价算，不信任前端 */
export const createOrderItemSchema = z
  .object({
    storeGoodsId: z.string().uuid("门店商品 ID 须为 UUID"),
    /** 计件数量；称重商品可不传（默认 1） */
    quantity: z.number().int().positive().min(1).optional(),
    /** 称重重量（>0）；称重商品通常必填，顾客自助下单可先挂「待称重」后由员工录入金额（核心按 actor.allowPendingWeight 放行） */
    weight: z.number().positive().max(99999.999).optional(),
    /** 规格 ID（二期）：有规格的商品必选，无规格的商品不可传 */
    skuId: z.string().uuid("规格 ID 须为 UUID").optional(),
    /** 选项 ID 列表（二期）：单选组最多一项，必选组至少一项 */
    optionIds: z.array(z.string().uuid("选项 ID 须为 UUID")).optional(),
    remark: z.string().trim().max(100).optional(),
  })
  .refine((v) => v.quantity !== undefined || v.weight !== undefined, {
    message: "数量或重量至少填一项",
  });
export type CreateOrderItemInput = z.infer<typeof createOrderItemSchema>;

/** 下单入参：storeId 显式传入（代客下单要指定门店），后端校验数据范围 */
export const createOrderSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  items: z.array(createOrderItemSchema).min(1, "至少点一样商品"),
  dineType: z.enum(ORDER_DINE_TYPES).default("DINE_IN"),
  tableNo: z.string().trim().max(16).optional(),
  /** 挂接的桌台会话（堂食点单/加菜必传；校验会话 OPEN 且同店） */
  tableSessionId: z.string().uuid("桌台会话 ID 须为 UUID").optional(),
  /** true=等叫暂不制作；false=本轮明确立即制作（不继承桌台等叫）；不传=桌台已等叫时自动继承 */
  hold: z.boolean().optional(),
  remark: z.string().trim().max(200).optional(),
  /**
   * 提交幂等键（可选，≤64 字符）：同一门店内唯一，重复提交返回原订单（不重复落单/扣库存/出单）。
   * 由客户端为「一次提交意图」生成并在重试时复用；顾客扫码下单的 opId 已复用同一列。
   * 同 key 不同 payload 会静默返回原单，靠客户端保证「同意图同 key、换意图换 key」；
   * 新客户端按调用域加命名空间前缀（pos: / takeout: / consumer:），服务端兼容旧版无前缀键。
   */
  clientRequestId: z.string().trim().min(1).max(64).optional(),
});
export type CreateOrderInput = z.infer<typeof createOrderSchema>;

/** 订单行（快照输出） */
export const orderItemSchema = z.object({
  id: z.string(),
  lineNo: z.number().int(),
  storeGoodsId: z.string().nullable(),
  goodsId: z.string().nullable(),
  goodsName: z.string(),
  unitPrice: z.number(),
  pricingType: z.enum(["FIXED", "WEIGHTED"]),
  unit: z.string(),
  quantity: z.number().int(),
  weight: z.number().nullable(),
  lineAmount: z.number(),
  remark: z.string().nullable(),
  /** 二期快照：规格写死名称与差价；选项写死名称和差价数组 */
  skuId: z.string().nullable(),
  skuName: z.string().nullable(),
  skuPriceAdjust: z.number(),
  modifiersSnapshot: z.array(modifierSnapshotSchema),
  /** 已退（划菜）数量：仅未收款订单可划菜；有效数量 = quantity - voidedQuantity */
  voidedQuantity: z.number().int(),
  /** 已退（划菜）金额：lineAmount 为下单快照原值，有效金额 = lineAmount - voidedAmount */
  voidedAmount: z.number(),
  /** 最近一次划菜原因（未划过为 null） */
  voidReason: z.string().nullable().optional(),
  /** 上菜时间：员工在 App 标记已上后回填；null=尚未上桌（与订单状态机正交） */
  servedAt: z.string().nullable().optional(),
  /** 上菜操作人姓名快照（审计留痕；历史未标记行为 null） */
  servedByName: z.string().nullable().optional(),
});
export type OrderItem = z.infer<typeof orderItemSchema>;

/** 订单头输出（详情含 items；列表可不含） */
export const orderSchema = z.object({
  id: z.string(),
  orderNo: z.string(),
  storeId: z.string(),
  status: z.enum(ORDER_STATUSES),
  dineType: z.enum(ORDER_DINE_TYPES),
  tableNo: z.string().nullable(),
  /** 挂接的桌台会话；历史订单/外带单可为空 */
  tableSessionId: z.string().nullable().optional(),
  totalAmount: z.number(),
  /** 下单员工：顾客扫码/小程序自助下单时为 null（无员工身份） */
  createdBy: z.string().nullable(),
  /**
   * 订单业务来源（迁移 0026；历史与员工单默认 STAFF）：STAFF / CUSTOMER_QR / CUSTOMER_MINI。
   * 注意与审计表/契约中的写入来源端 WRITE_SOURCE（web / desktop-workbench / mobile-app / system）区分，严禁混用。
   */
  source: z.enum(ORDER_SOURCES),
  remark: z.string().nullable(),
  createdAt: z.string(),
  paidAt: z.string().nullable(),
  /** 收款审计：历史已收款订单可能没有记录，如实保留 null，不回填编造值 */
  paymentMethod: z.enum(PAYMENT_METHODS).nullable(),
  paidBy: z.string().nullable(),
  paidByName: z.string().nullable(),
  receivedAmount: z.number().nullable(),
  changeAmount: z.number().nullable(),
  /** 渠道交易流水号（微信/支付宝/银行卡等非现金收款的渠道凭证号）；现金或未登记为 null */
  channelTxnNo: z.string().nullable().optional(),
  /** 最后一个菜品上桌时间；历史订单为空 */
  preparingAt: z.string().nullable(),
  /** 等叫开始时间：非空且 calledAt 为空=后厨暂不做（等叫）；历史订单为空 */
  holdAt: z.string().nullable().optional(),
  /** 叫起时间：等叫订单被叫起后写入，后厨开始制作并从此刻计等待时长 */
  calledAt: z.string().nullable().optional(),
  completedAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  /** 取消原因（取消时由操作人填写；其他状态为 null） */
  cancelReason: z.string().nullable(),
  items: z.array(orderItemSchema).optional(),
  /** 详情附带售后记录；列表不返回，避免大对象 */
  adjustments: z.array(orderAdjustmentSchema).optional(),
});
export type Order = z.infer<typeof orderSchema>;

/**
 * 员工录入称重菜金额（未收款 CREATED 订单）：
 * - amount 必填（员工按实际称重结果填写金额，单位元，>0）；weight 选填（单位取行 unit，不传时按 amount/单价折算用于后厨展示）；
 * - 只有 WEIGHTED 行可录入；录入后回写该行 weight/lineAmount 并重算订单应收；收款前必须全部称重录入完成。
 */
export const updateOrderItemWeightSchema = z.object({
  amount: z.number().positive("称重金额必须大于 0").max(999999, "称重金额过大"),
  weight: z.number().positive("称重重量必须大于 0").max(99999.999, "称重重量过大").optional(),
});
export type UpdateOrderItemWeightInput = z.infer<typeof updateOrderItemWeightSchema>;

/** 订单列表查询 */
export const listOrdersQuerySchema = pageQuerySchema.extend({
  storeId: z.string().uuid().optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  /** 按用餐方式过滤：门店现场只看外带单时传 TAKEOUT，不传=全部 */
  dineType: z.enum(ORDER_DINE_TYPES).optional(),
  keyword: z.string().trim().max(64).optional(),
  /**
   * 下单时间半开区间 [createdFrom, createdTo) 的 ISO 8601 时间戳（带时区/ Z）。
   * 收银台「订单」检索的「今日 / 近 7 天」按门店所在时区换算成时刻后传过来：
   * 在服务端分页过滤，而不是把首页取回端上再筛（订单多时端上过滤会漏单）。
   */
  createdFrom: z.string().datetime({ offset: true }).optional(),
  createdTo: z.string().datetime({ offset: true }).optional(),
  /**
   * 只看已收款订单（PAID / PREPARING / COMPLETED，与报表营收口径 REVENUE_ORDER_STATUSES 一致）。
   * 从销售报表 / 资金日报下钻时打开：报表只统计已收款单，订单列表默认含未收款与取消单，
   * 不带这个开关就会出现「报表 1603 单、点进去 1675 条」的口径错位。
   */
  paidOnly: z.coerce.boolean().optional(),
});
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;

/** KDS 工单查询 */
export const kdsTicketsQuerySchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  status: z.array(z.enum(KDS_TICKET_STATUSES)).optional(),
});
export type KdsTicketsQuery = z.infer<typeof kdsTicketsQuerySchema>;

/**
 * 状态流转入参：通用接口仅允许 PREPARING / COMPLETED / CANCELLED。
 * PAID 必须走 POST /orders/:id/pay，以强制记录收款审计字段。
 * 取消时建议携带 reason（2–200 字）留痕；仅 CANCELLED 会落库到 cancel_reason。
 */
export const updateOrderStatusSchema = z.object({
  status: z.enum(ORDER_TARGET_STATUSES),
  /** 取消原因：取消是留痕动作，必须写明原因（落操作日志与订单备注） */
  reason: z
    .string()
    .trim()
    .min(2, "取消原因至少 2 个字")
    .max(200, "取消原因最长 200 字")
    .optional(),
  /**
   * 取消复核（门店角色取消已出厨单的订单时必填）：复核人工号 + 本人资金 PIN。
   * 复核人须为经理/店长/财务/超管且与操作人不同；已上菜订单禁止整单取消。
   */
  approver: z
    .object({
      employeeNo: employeeNoSchema,
      pin: fundPinSchema,
    })
    .optional(),
});
export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>;

/**
 * 未收款订单行级退菜（划菜）入参：quantity 缺省=退该行剩余全部数量（称重行仅支持整行）。
 * 金额由服务端按行快照计算（lineAmount × 退量 / 原数量），不接受前端传金额。
 * 退菜须双人复核：approver 为复核经理 11 位工号 + 4-6 位资金 PIN，且不能与操作人本人相同。
 */
export const voidOrderItemSchema = z.object({
  quantity: z.number().int().positive().max(9999).optional(),
  reason: z.string().trim().min(2, "退菜原因至少 2 个字").max(200, "退菜原因最长 200 字"),
  approver: z
    .object({
      employeeNo: employeeNoSchema,
      pin: fundPinSchema,
    })
    .optional(),
});
export type VoidOrderItemInput = z.infer<typeof voidOrderItemSchema>;

/** 收银台补打单据类型：结账单（仅已收款单）/ 后厨单（未取消单） */
export const ORDER_REPRINT_TYPES = ["RECEIPT", "KITCHEN"] as const;
export type OrderReprintType = (typeof ORDER_REPRINT_TYPES)[number];

/** 收银台补打入参：按订单快照重新生成打印任务（新 task_no，票面标注「补打」，不开钱箱） */
export const reprintOrderTicketSchema = z.object({
  type: z.enum(ORDER_REPRINT_TYPES),
});
export type ReprintOrderTicketInput = z.infer<typeof reprintOrderTicketSchema>;

/**
 * 收款入参：一单一次全额收款；实收不得低于订单金额，找零由服务端算，不接受前端传入。
 * channelTxnNo：非现金收款的渠道交易流水号（微信/支付宝/银行卡的凭证号），供日结对账；
 * 服务端只做长度与去空白规范化，不校验与渠道的真实性（无支付网关时无法在线核验）。
 * 现金收款会忽略该字段并落 null（避免前端切回现金后残留文本被误存）。
 */
export const payOrderSchema = z.object({
  paymentMethod: z.enum(PAYMENT_METHODS),
  receivedAmount: z.number().positive("实收金额须大于 0").max(999999.99, "实收金额超出上限"),
  channelTxnNo: z.string().trim().min(1, "渠道流水号不能为空白").max(64, "渠道流水号最长 64 位").optional(),
});
export type PayOrderInput = z.infer<typeof payOrderSchema>;

/**
 * 补录渠道流水号入参（对账清单里给已收款订单补登记）：
 * 只有已收款（PAID / PREPARING / COMPLETED）且为渠道收款（微信 / 支付宝 / 银行卡）的订单可补录；
 * 现金与其他线下方式无需补录。长度口径与收款时一致（trim 后 1–64 位）。
 */
export const backfillChannelTxnSchema = z.object({
  channelTxnNo: z.string().trim().min(1, "渠道流水号不能为空白").max(64, "渠道流水号最长 64 位"),
});
export type BackfillChannelTxnInput = z.infer<typeof backfillChannelTxnSchema>;
