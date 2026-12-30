/**
 * 店内退菜口径纯函数（可单测，不依赖 Vue/请求层）：与后端 order.service / order-adjustment.service 同口径。
 * - 未收款划菜：可划数量 = 原数量 - 已划数量；已上菜行 0（须先收款再走售后退菜）；
 * - 已收款售后退菜：可退数量 = 原数量 - 已划数量 - 已售后退数量。
 */
import type { Order, OrderItem } from "@restaurant/shared";

/** 订单各行的已售后退数量（RETURN_ITEM 明细累计） */
export function returnedQuantityByItem(order: Order | null | undefined): Map<string, number> {
  const map = new Map<string, number>();
  for (const adj of order?.adjustments ?? []) {
    for (const line of adj.items ?? []) {
      map.set(line.orderItemId, (map.get(line.orderItemId) ?? 0) + line.quantity);
    }
  }
  return map;
}

/** 同一订单行已售后退款金额合计（用于「退剩余」时取整，与服务端算法一致） */
export function returnedAmountByItem(order: Order | null | undefined): Map<string, number> {
  const map = new Map<string, number>();
  for (const adj of order?.adjustments ?? []) {
    for (const line of adj.items ?? []) {
      map.set(line.orderItemId, Math.round(((map.get(line.orderItemId) ?? 0) + line.amount) * 100) / 100);
    }
  }
  return map;
}

/** 未收款划菜：该行剩余可划数量；已上菜行禁止未收款退菜（防先吃后划退） */
export function voidableQuantity(item: OrderItem): number {
  if (item.servedAt) return 0;
  return Math.max(0, item.quantity - (item.voidedQuantity ?? 0));
}

/** 已收款售后退菜：该行剩余可退数量（扣除未收款划菜与已售后退菜） */
export function returnableQuantity(order: Order | null | undefined, item: OrderItem): number {
  if (!order) return 0;
  const returned = returnedQuantityByItem(order).get(item.id) ?? 0;
  return Math.max(0, item.quantity - (item.voidedQuantity ?? 0) - returned);
}

