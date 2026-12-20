/**
 * 金额与账单纯逻辑（渲染层单测对象）：
 * - 所有金额按「分」四舍五入，避免浮点误差；
 * - 找零预览与长短款预览仅用于 UI 即时反馈，最终以服务端计算为准。
 */
import type { Order } from "@restaurant/shared";

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** 金额展示：¥12.50（负数保留负号） */
export function formatMoney(value: number | null | undefined): string {
  const num = typeof value === "number" && Number.isFinite(value) ? value : 0;
  const sign = num < 0 ? "-" : "";
  return `${sign}¥${Math.abs(roundMoney(num)).toFixed(2)}`;
}

/** 金额展示（不带符号，表格/输入框旁用） */
export function formatAmount(value: number | null | undefined): string {
  const num = typeof value === "number" && Number.isFinite(value) ? value : 0;
  return roundMoney(num).toFixed(2);
}

/** 找零预览：实收 - 应付（不足返回负数，由调用方判是否可收款） */
export function calcChange(received: number, total: number): number {
  return roundMoney(received - total);
}

/** 实收是否足够（按分比较，避免 0.1+0.2 误差） */
export function isPaymentSufficient(received: number, total: number): boolean {
  if (!Number.isFinite(received) || !Number.isFinite(total)) return false;
  return Math.round(received * 100) >= Math.round(total * 100);
}

/** 交班长短款预览：实收现金 - 备用金 - 应收现金（正=长款，负=短款） */
export function calcCashDiff(cashCounted: number, cashFloat: number, cashExpected: number): number {
  return roundMoney(cashCounted - cashFloat - cashExpected);
}

/** 长短款文案：严禁以长补短，如实展示长款/短款/平账 */
export function describeCashDiff(diff: number): string {
  const rounded = roundMoney(diff);
  if (rounded > 0) return `长款 ${formatMoney(rounded)}`;
  if (rounded < 0) return `短款 ${formatMoney(Math.abs(rounded))}`;
  return "平账";
}

export interface SessionBillSummary {
  orderCount: number;
  totalAmount: number;
  paidAmount: number;
  unpaidAmount: number;
  unpaidCount: number;
}

/** 会话账单聚合：按订单状态聚合应收/已收/未收（未收款=CREATED 且未取消） */
export function summarizeOrders(orders: readonly Order[]): SessionBillSummary {
  let totalAmount = 0;
  let paidAmount = 0;
  let unpaidAmount = 0;
  let unpaidCount = 0;
  let orderCount = 0;
  for (const order of orders) {
    if (order.status === "CANCELLED") continue;
    orderCount += 1;
    totalAmount += order.totalAmount;
    if (order.status === "CREATED") {
      unpaidCount += 1;
      unpaidAmount += order.totalAmount;
    } else {
      paidAmount += order.totalAmount;
    }
  }
  return {
    orderCount,
    totalAmount: roundMoney(totalAmount),
    paidAmount: roundMoney(paidAmount),
    unpaidAmount: roundMoney(unpaidAmount),
    unpaidCount,
  };
}
