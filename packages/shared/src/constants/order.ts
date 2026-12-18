/** 订单领域常量：状态机、就餐类型；前后端唯一口径。 */

/** 订单状态：CREATED→PAID→COMPLETED，另 CANCELLED（终态） */
export const ORDER_STATUSES = ["CREATED", "PAID", "COMPLETED", "CANCELLED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  CREATED: "待收款",
  PAID: "已收款",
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

/** 流转目标状态：CREATED 为初始态，不可作为流转目标（不可回退到待收款） */
export const ORDER_TARGET_STATUSES = ["PAID", "COMPLETED", "CANCELLED"] as const;
export type OrderTargetStatus = (typeof ORDER_TARGET_STATUSES)[number];

/**
 * 允许的状态流转（一期）：
 * - CREATED → PAID（收银）/ CANCELLED（未收款可取消）
 * - PAID → COMPLETED（出餐完成）
 * - 已收款取消涉及退款，一期不做；COMPLETED/CANCELLED 为终态。
 */
export const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, readonly OrderTargetStatus[]> = {
  CREATED: ["PAID", "CANCELLED"],
  PAID: ["COMPLETED"],
  COMPLETED: [],
  CANCELLED: [],
};
