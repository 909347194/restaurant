/** 售后调整常量：退款、退菜、折扣。金额在库中正数存储，报表按扣减项解释。 */
import { ROLE_CODES, type RoleCode } from "./roles.js";

export const ORDER_ADJUSTMENT_TYPES = ["REFUND", "RETURN_ITEM", "DISCOUNT"] as const;
export type OrderAdjustmentType = (typeof ORDER_ADJUSTMENT_TYPES)[number];

/**
 * 资金复核人角色：退款与免单（全额折扣）需其中一员用本人 PIN 二次确认。
 * 与操作人必须不同（双人原则）；店长/经理/超管为门店与总部资金线，财务亦可复核账务。
 * 普通员工/厨师线无复核资格——即使持有退款入口权限，也不能独自完成资金冲减。
 */
export const FUND_REVIEW_ROLES: readonly RoleCode[] = Object.freeze([
  ROLE_CODES.SUPER_ADMIN,
  ROLE_CODES.STORE_MANAGER,
  ROLE_CODES.MANAGER,
  ROLE_CODES.FINANCE,
] as readonly RoleCode[]);

export const ORDER_ADJUSTMENT_TYPE_LABELS: Record<OrderAdjustmentType, string> = {
  REFUND: "退款",
  RETURN_ITEM: "退菜",
  DISCOUNT: "折扣",
};

/** 报表口径说明：退款与退菜合并为 refundAmount，折扣单独列出。 */
export const ADJUSTMENT_SCOPE_NOTE =
  "退款/退菜与折扣按登记时间计入区间；净销售额 = 原始销售额 - 退款/退菜 - 折扣";

/**
 * 当班资金预警阈值（收银台当日门店累计，北京时间自然日）：
 * - 达到 warnAmount 黄牌提示；达到 dangerAmount 红牌强提示并建议复核；
 * - 当日退款/退菜笔数达到 refundCount 也提示异常频次。
 * 只做提示，不拦截业务；阈值集中在此处，前后端同一口径。
 */
export const FUND_ALERT_THRESHOLDS = Object.freeze({
  warnAmount: 500,
  dangerAmount: 2000,
  refundCount: 5,
});

/** 订单售后累计调整金额（退款 + 退菜 + 折扣），用于计算净额；订单 totalAmount 保持收款时原值 */
export function orderAdjustmentTotal(adjustments?: ReadonlyArray<{ amount: number }> | null): number {
  if (!adjustments || adjustments.length === 0) return 0;
  return Math.round(adjustments.reduce((sum, a) => sum + a.amount, 0) * 100) / 100;
}

/** 订单净额 = 订单金额 - 累计售后调整（不小于 0） */
export function orderNetAmount(order: { totalAmount: number; adjustments?: ReadonlyArray<{ amount: number }> | null }): number {
  return Math.max(0, Math.round((order.totalAmount - orderAdjustmentTotal(order.adjustments)) * 100) / 100);
}
