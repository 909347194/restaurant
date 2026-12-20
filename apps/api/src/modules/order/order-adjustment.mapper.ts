/** 售后调整行 → shared 契约类型，集中处理 numeric 到 number 的转换。 */
import type { OrderAdjustment, OrderAdjustmentItem } from "@restaurant/shared";
import type { OrderAdjustmentItemRow, OrderAdjustmentRow } from "./order-adjustment.table.js";

export function toOrderAdjustmentItem(row: OrderAdjustmentItemRow): OrderAdjustmentItem {
  return {
    id: row.id,
    orderAdjustmentId: row.adjustmentId,
    orderItemId: row.orderItemId,
    lineNo: row.lineNo,
    goodsName: row.goodsName,
    quantity: row.quantity,
    amount: Number(row.amount),
  };
}

export function toOrderAdjustment(
  row: OrderAdjustmentRow & { orderNo?: string },
  items?: OrderAdjustmentItemRow[],
): OrderAdjustment {
  return {
    id: row.id,
    orderId: row.orderId,
    ...(row.orderNo ? { orderNo: row.orderNo } : {}),
    storeId: row.storeId,
    type: row.type as OrderAdjustment["type"],
    amount: Number(row.amount),
    reason: row.reason,
    operatorId: row.operatorId,
    operatorName: row.operatorName,
    approverId: row.approverId ?? null,
    approverName: row.approverName ?? null,
    createdAt: row.createdAt.toISOString(),
    ...(items ? { items: items.map(toOrderAdjustmentItem) } : {}),
  };
}
