/** 订单行/订单头 → 前后端共享契约类型的映射（service 与 kds 共用，避免两处重复）。 */
import type { ModifierSnapshot, Order, OrderAdjustment, OrderItem } from "@restaurant/shared";
import type { OrderItemRow, OrderRow } from "./order.table.js";

export function timestamp(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export function toOrderItem(row: OrderItemRow): OrderItem {
  return {
    id: row.id,
    lineNo: row.lineNo,
    storeGoodsId: row.storeGoodsId,
    goodsId: row.goodsId,
    goodsName: row.goodsName,
    unitPrice: Number(row.unitPrice),
    pricingType: row.pricingType as OrderItem["pricingType"],
    unit: row.unit,
    quantity: row.quantity,
    weight: row.weight === null ? null : Number(row.weight),
    lineAmount: Number(row.lineAmount),
    remark: row.remark,
    skuId: row.skuId,
    skuName: row.skuName,
    skuPriceAdjust: Number(row.skuPriceAdjust),
    modifiersSnapshot: (row.modifiersSnapshot ?? []) as ModifierSnapshot[],
    voidedQuantity: row.voidedQuantity ?? 0,
    voidedAmount: Number(row.voidedAmount ?? 0),
    voidReason: row.voidReason ?? null,
    servedAt: timestamp(row.servedAt),
    servedByName: row.servedByName ?? null,
  };
}

export function toOrder(
  row: OrderRow,
  items?: OrderItemRow[],
  adjustments?: OrderAdjustment[],
): Order {
  return {
    id: row.id,
    orderNo: row.orderNo,
    storeId: row.storeId,
    status: row.status as Order["status"],
    dineType: row.dineType as Order["dineType"],
    tableNo: row.tableNo,
    tableSessionId: row.tableSessionId ?? null,
    totalAmount: Number(row.totalAmount),
    createdBy: row.createdBy ?? null,
    source: (row.source ?? "STAFF") as Order["source"],
    remark: row.remark,
    createdAt: row.createdAt.toISOString(),
    paidAt: timestamp(row.paidAt),
    paymentMethod: row.paymentMethod as Order["paymentMethod"],
    paidBy: row.paidBy,
    paidByName: row.paidByName,
    receivedAmount: row.receivedAmount === null ? null : Number(row.receivedAmount),
    changeAmount: row.changeAmount === null ? null : Number(row.changeAmount),
    channelTxnNo: row.channelTxnNo ?? null,
    preparingAt: timestamp(row.preparingAt),
    holdAt: timestamp(row.holdAt ?? null),
    calledAt: timestamp(row.calledAt ?? null),
    completedAt: timestamp(row.completedAt),
    cancelledAt: timestamp(row.cancelledAt),
    cancelReason: row.cancelReason ?? null,
    ...(items ? { items: items.map(toOrderItem) } : {}),
    ...(adjustments ? { adjustments } : {}),
  };
}
