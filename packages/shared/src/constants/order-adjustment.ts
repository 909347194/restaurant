/** 售后调整常量：退款、退菜、折扣。金额在库中正数存储，报表按扣减项解释。 */

export const ORDER_ADJUSTMENT_TYPES = ["REFUND", "RETURN_ITEM", "DISCOUNT"] as const;
export type OrderAdjustmentType = (typeof ORDER_ADJUSTMENT_TYPES)[number];

export const ORDER_ADJUSTMENT_TYPE_LABELS: Record<OrderAdjustmentType, string> = {
  REFUND: "退款",
  RETURN_ITEM: "退菜",
  DISCOUNT: "折扣",
};

/** 报表口径说明：退款与退菜合并为 refundAmount，折扣单独列出。 */
export const ADJUSTMENT_SCOPE_NOTE =
  "退款/退菜与折扣按登记时间计入区间；净销售额 = 原始销售额 - 退款/退菜 - 折扣";

/** 订单售后累计调整金额（退款 + 退菜 + 折扣），用于计算净额；订单 totalAmount 保持收款时原值 */
export function orderAdjustmentTotal(adjustments?: ReadonlyArray<{ amount: number }> | null): number {
  if (!adjustments || adjustments.length === 0) return 0;
  return Math.round(adjustments.reduce((sum, a) => sum + a.amount, 0) * 100) / 100;
}

/** 订单净额 = 订单金额 - 累计售后调整（不小于 0） */
export function orderNetAmount(order: { totalAmount: number; adjustments?: ReadonlyArray<{ amount: number }> | null }): number {
  return Math.max(0, Math.round((order.totalAmount - orderAdjustmentTotal(order.adjustments)) * 100) / 100);
}
