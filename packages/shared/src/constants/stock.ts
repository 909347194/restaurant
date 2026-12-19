/** 库存常量：采购单状态、库存流水类型与口径说明（前后端唯一来源）。 */

/** 采购单状态：DRAFT=草稿（未入库，不影响库存）；APPROVED=已审核入库（已写库存流水）。 */
export const PURCHASE_ORDER_STATUSES = ["DRAFT", "APPROVED"] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

export const PURCHASE_ORDER_STATUS_LABELS: Record<PurchaseOrderStatus, string> = {
  DRAFT: "待审核",
  APPROVED: "已入库",
};

/**
 * 库存流水类型：
 * - PURCHASE 采购入库（本阶段实现）
 * - SALE 销售扣减 / RETURN 退菜冲回 / COUNT_ADJUST 盘点调整（后续任务接入）
 * 常量先定义齐全，避免后续改枚举值造成历史流水语义漂移。
 */
export const INVENTORY_MOVEMENT_TYPES = ["PURCHASE", "SALE", "RETURN", "COUNT_ADJUST"] as const;
export type InventoryMovementType = (typeof INVENTORY_MOVEMENT_TYPES)[number];

export const INVENTORY_MOVEMENT_TYPE_LABELS: Record<InventoryMovementType, string> = {
  PURCHASE: "采购入库",
  SALE: "销售扣减",
  RETURN: "退菜冲回",
  COUNT_ADJUST: "盘点调整",
};

/** 库存口径说明：直接展示在台账/采购页，避免前后端各自解释。 */
export const INVENTORY_SCOPE_NOTE =
  "库存按门店 × 商品维护；采购审核入库后按移动加权平均更新成本，收款时按订单行扣减、退菜时冲回，所有增减均留流水。库存数量为参考值，沽清以店员手工置为准。";

/** 移动加权平均口径（写进 UI 提示，避免财务对成本来源有歧义）。 */
export const WEIGHTED_AVERAGE_COST_NOTE =
  "移动加权平均成本 =（原库存数量 × 原平均成本 + 本次入库数量 × 本次单价）÷（原库存数量 + 本次入库数量）";
