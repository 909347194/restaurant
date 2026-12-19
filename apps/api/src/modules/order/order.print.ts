/**
 * 订单打印载荷组装：把订单快照翻译成门店端模板（receipt-default / kitchen-default）认的字段。
 *
 * 口径：
 * - 云端只下发「模板 ID + 业务数据」，排版在门店端（desktop print-bridge）完成，这里不拼 ESC/POS；
 * - 载荷全部取自订单快照（goodsName / lineAmount / 规格选项快照），不回头 JOIN 主数据——
 *   改价改名后补打/补拉仍是下单那一刻的票面；
 * - 金额一律为元（number），时间按北京时区 `YYYY-MM-DD HH:mm` 格式化（门店时钟不可信）。
 */
import { PAYMENT_METHOD_LABELS, beijingDateTime, type PaymentMethod } from "@restaurant/shared";

/** 订单行快照中打印需要的字段（兼容 order_items 行、NewOrderItemRow 与 OrderItem 输出） */
export interface PrintableOrderItem {
  goodsName: string;
  pricingType: string;
  unit: string;
  quantity?: number | null;
  weight?: string | number | null;
  lineAmount: string | number;
  remark?: string | null;
  skuName?: string | null;
  /** jsonb 快照，运行期按数组解析（兼容历史空值） */
  modifiersSnapshot?: unknown;
  /** 未收款划菜累计（迁移 0025）：打印只出有效数量与有效金额，整行退完的不上票面 */
  voidedQuantity?: number | null;
  voidedAmount?: string | number | null;
}

/** 整行已退（划菜）完的订单行不再上票面（后厨单/结账单均同口径） */
function isFullyVoided(item: PrintableOrderItem): boolean {
  const qty = item.quantity ?? 1;
  return qty - (item.voidedQuantity ?? 0) <= 0;
}

/**
 * 行项目 → 模板 item：称重商品数量列打重量（模板统一渲染 `x数量`），规格/选项/单位并入 spec。
 * spec 为空时不传该键，避免模板把 remark 当规格吞掉。
 */
function toPrintItem(item: PrintableOrderItem): Record<string, unknown> {
  const weighted = item.pricingType === "WEIGHTED" && item.weight !== null && item.weight !== undefined;
  const effectiveQty = Math.max(0, (item.quantity ?? 1) - (item.voidedQuantity ?? 0));
  const qty = weighted ? Number(item.weight) : effectiveQty;
  const effectiveAmount = Math.max(0, Number(item.lineAmount) - Number(item.voidedAmount ?? 0));
  const specParts: string[] = [];
  if (item.skuName) specParts.push(item.skuName);
  const modifiers = Array.isArray(item.modifiersSnapshot)
    ? (item.modifiersSnapshot as Array<{ optionName?: string }>)
    : [];
  for (const modifier of modifiers) {
    if (modifier?.optionName) specParts.push(modifier.optionName);
  }
  if (weighted && item.unit) specParts.push(item.unit);
  const spec = specParts.join("/");

  return {
    name: item.goodsName,
    qty,
    amount: Math.round(effectiveAmount * 100) / 100,
    ...(spec ? { spec } : {}),
    ...(item.remark ? { remark: item.remark } : {}),
  };
}

export interface KitchenPrintSource {
  orderNo: string;
  tableNo: string | null;
  remark: string | null;
  items: PrintableOrderItem[];
  createdAt: Date;
}

/** 后厨单：桌台（外带标注）、单号、整单备注、行项目（不打金额） */
export function buildKitchenPrintPayload(order: KitchenPrintSource): Record<string, unknown> {
  return {
    tableNo: order.tableNo ?? "外带",
    orderNo: order.orderNo,
    printedAt: beijingDateTime(order.createdAt),
    items: order.items.filter((item) => !isFullyVoided(item)).map(toPrintItem),
    ...(order.remark ? { remark: order.remark } : {}),
  };
}

export interface ReceiptPrintSource {
  storeName: string;
  orderNo: string;
  tableNo: string | null;
  paidAt: Date;
  paidByName: string | null;
  paymentMethod: string;
  totalAmount: number;
  receivedAmount: number;
  changeAmount: number;
  remark: string | null;
  items: PrintableOrderItem[];
}

/** 结账单：门店/桌台/收银/明细/合计/支付方式/实收/找零；现金收款开钱箱 */
export function buildReceiptPrintPayload(order: ReceiptPrintSource): Record<string, unknown> {
  const method = order.paymentMethod as PaymentMethod;
  return {
    storeName: order.storeName,
    orderNo: order.orderNo,
    ...(order.tableNo ? { tableNo: order.tableNo } : {}),
    ...(order.paidByName ? { operatorName: order.paidByName } : {}),
    paidAt: beijingDateTime(order.paidAt),
    items: order.items.filter((item) => !isFullyVoided(item)).map(toPrintItem),
    totalAmount: order.totalAmount,
    payMethodLabel: PAYMENT_METHOD_LABELS[method] ?? order.paymentMethod,
    paidAmount: order.receivedAmount,
    changeAmount: order.changeAmount,
    openDrawer: order.paymentMethod === "CASH",
    ...(order.remark ? { remark: order.remark } : {}),
  };
}
