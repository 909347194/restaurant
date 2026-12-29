/** 订单领域常量：状态机、就餐类型；前后端唯一口径。 */

/** 订单状态：CREATED→PAID→PREPARING→COMPLETED，另 CANCELLED（终态） */
export const ORDER_STATUSES = ["CREATED", "PAID", "PREPARING", "COMPLETED", "CANCELLED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** 订单来源：员工点单 / 顾客扫码 H5 / 顾客小程序（未来壳） */
export const ORDER_SOURCES = ["STAFF", "CUSTOMER_QR", "CUSTOMER_MINI"] as const;
export type OrderSource = (typeof ORDER_SOURCES)[number];

export const ORDER_SOURCE_LABELS: Record<OrderSource, string> = {
  STAFF: "员工点单",
  CUSTOMER_QR: "顾客扫码",
  CUSTOMER_MINI: "顾客小程序",
};

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  CREATED: "待收款",
  PAID: "已收款",
  PREPARING: "制作中",
  COMPLETED: "已完成",
  CANCELLED: "已取消",
};

/** 就餐类型：堂食 / 外带 */
export const ORDER_DINE_TYPES = ["DINE_IN", "TAKEOUT"] as const;
export type DineType = (typeof ORDER_DINE_TYPES)[number];

export const ORDER_DINE_TYPE_LABELS: Record<DineType, string> = {
  DINE_IN: "堂食",
  TAKEOUT: "外带",
};

/** 支付方式：一期手动收款，不接支付网关；OTHER 覆盖代金券等线下方式。 */
export const PAYMENT_METHODS = ["CASH", "WECHAT", "ALIPAY", "CARD", "OTHER"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  CASH: "现金",
  WECHAT: "微信",
  ALIPAY: "支付宝",
  CARD: "银行卡",
  OTHER: "其他",
};

/**
 * 渠道流水号必填的收款方式：这些方式由支付渠道/银行生成交易流水号，
 * 日结对账时需要与渠道账单逐笔核对；未登记流水号的会在对账清单里标「缺流水号」。
 * 现金没有渠道流水号；OTHER（代金券等线下方式）流水号选填。
 */
export const CHANNEL_TXN_REQUIRED_METHODS: readonly PaymentMethod[] = ["WECHAT", "ALIPAY", "CARD"];

/** 该支付方式是否要求登记渠道流水号（同一判断用于收款端必填校验与对账清单缺失标记） */
export function requiresChannelTxn(method: PaymentMethod | null | undefined): boolean {
  if (method === null || method === undefined) return false;
  return CHANNEL_TXN_REQUIRED_METHODS.includes(method);
}

/**
 * 通用状态接口的合法目标：不含 PAID。
 * PAID 必须走 POST /orders/:id/pay 以强制记录支付方式、收款人、实收与找零；
 * 若在这里放开 PAID，就会出现「已收款但查不到收款人」的脏订单。
 */
export const ORDER_TARGET_STATUSES = ["PREPARING", "COMPLETED", "CANCELLED"] as const;
export type OrderTargetStatus = (typeof ORDER_TARGET_STATUSES)[number];

/**
 * 允许的状态流转：
 * - CREATED → PAID（收款）/ CANCELLED（未收款可取消）
 * - PAID → PREPARING（KDS 接单）/ COMPLETED（直接完成，兼容小店一步出餐）
 * - PREPARING → COMPLETED（出餐完成）
 * - 已收款取消涉及退款，一期不做；COMPLETED/CANCELLED 为终态。
 * - 这里描述状态机可能性，含 CREATED→PAID；但 PAID 的写入口只有专用 pay 接口（见 ORDER_TARGET_STATUSES）。
 */
export const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  CREATED: ["PAID", "CANCELLED"],
  PAID: ["PREPARING", "COMPLETED"],
  PREPARING: ["COMPLETED"],
  COMPLETED: [],
  CANCELLED: [],
};

/**
 * 后厨大屏关注的状态。
 * - PAID / PREPARING：收款后下单链路（先付后吃）的工单；
 * - CREATED：落单即出后厨单（先吃后付）门店的工单——后厨纸单已经出了，屏幕必须同步，
 *   具体是否纳入由 kds.service 按门店 kitchenPrintTiming 决定。
 */
export const KDS_TICKET_STATUSES = ["CREATED", "PAID", "PREPARING"] as const;
export type KdsTicketStatus = (typeof KDS_TICKET_STATUSES)[number];

/** 订单行有效数量：原数量 - 已退（划菜）数量；称重行 quantity 恒为 1，整行退后为 0 */
export function orderItemEffectiveQuantity(item: { quantity: number; voidedQuantity?: number | null }): number {
  return Math.max(0, item.quantity - (item.voidedQuantity ?? 0));
}

/** 订单行有效金额：下单快照金额 - 已退（划菜）金额 */
export function orderItemEffectiveAmount(item: { lineAmount: number; voidedAmount?: number | null }): number {
  return Math.max(0, Math.round((item.lineAmount - (item.voidedAmount ?? 0)) * 100) / 100);
}
