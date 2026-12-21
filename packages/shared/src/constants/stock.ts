/** 库存常量：采购单状态、库存流水类型与口径说明（前后端唯一来源）。 */

/** 采购单状态：DRAFT=草稿（未入库，不影响库存）；APPROVED=已审核入库（已写库存流水）。 */
export const PURCHASE_ORDER_STATUSES = ["DRAFT", "APPROVED"] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

export const PURCHASE_ORDER_STATUS_LABELS: Record<PurchaseOrderStatus, string> = {
  DRAFT: "待审核",
  APPROVED: "已入库",
};

/**
 * 盘点单状态（2026-12-21 起盘点改为「录入 → 核对」两段）：
 * - PENDING：门店已在桌面工作台录入实盘数，**不改库存**，等管理端核对；
 * - CONFIRMED：管理端核对确认，按「实盘 − 提交时账面」差额调账并写 COUNT_ADJUST 流水；
 * - REJECTED：管理端驳回（原因必填），不改库存，门店可重新录入。
 */
export const INVENTORY_COUNT_STATUSES = ["PENDING", "CONFIRMED", "REJECTED"] as const;
export type InventoryCountStatus = (typeof INVENTORY_COUNT_STATUSES)[number];

export const INVENTORY_COUNT_STATUS_LABELS: Record<InventoryCountStatus, string> = {
  PENDING: "待核对",
  CONFIRMED: "已核对",
  REJECTED: "已驳回",
};

/** 管理端核对动作：确认调账 / 驳回。 */
export const INVENTORY_COUNT_REVIEW_ACTIONS = ["CONFIRM", "REJECT"] as const;
export type InventoryCountReviewAction = (typeof INVENTORY_COUNT_REVIEW_ACTIONS)[number];

/** 单张盘点单最多明细行数（一次盘点录入的上限）。 */
export const INVENTORY_COUNT_ITEMS_MAX = 200;

/** 盘点流程口径（前后端共用文案）：录入在桌面工作台，核对在管理端。 */
export const INVENTORY_COUNT_FLOW_NOTE =
  "采购与盘点由门店在桌面工作台（店长/厨师长）录入收集，管理端负责核对：采购单核对后入库；盘点单核对确认后按「实盘 − 提交时账面」的差额调整库存并写流水，驳回不改库存。";

/**
 * 库存流水类型：
 * - PURCHASE 采购入库（本阶段实现）
 * - SALE 销售扣减 / RETURN 退菜冲回 / COUNT_ADJUST 盘点调整（盘点单核对确认时写入）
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
