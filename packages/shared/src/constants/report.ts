/**
 * 报表口径常量：前后端共用的唯一来源，避免口径漂移。
 * 设计见 docs/design/2026-12-19-财务跨店报表设计.md。
 */

/** 营收口径：只算已收款订单；CREATED 未收款、CANCELLED 不计。 */
export const REVENUE_ORDER_STATUSES = ["PAID", "PREPARING", "COMPLETED"] as const;
export type RevenueOrderStatus = (typeof REVENUE_ORDER_STATUSES)[number];

/** 前端口径说明：与 REVENUE_ORDER_STATUSES 同步，避免两端口径文案漂移。 */
export const REVENUE_SCOPE_NOTE = "仅统计已收款的订单（已收款 / 制作中 / 已完成），未收款与取消单不计入";

/** 净额口径说明：原始销售额不覆盖，售后调整按登记时间计入当前区间。 */
export const NET_SCOPE_NOTE =
  "净销售额 = 原始销售额 - 退款/退菜 - 折扣；售后调整按登记时间计入当前区间，商品排行仍按订单快照原始销售额统计";

/**
 * 资金日报口径说明：固定按北京自然日与门店聚合，不做班次与日结锁定。
 * 订单按销售发生日（下单日）归日，不是收款日；收款日口径属于未来的「收款日报」，不可静默替换。
 */
export const FUNDS_DAILY_SCOPE_NOTE =
  "按销售发生日（订单创建日）与门店聚合真实订单及售后调整；未收款与取消单不计，退款/退菜与折扣按登记日计入";
