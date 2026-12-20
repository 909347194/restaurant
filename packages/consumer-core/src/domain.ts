import {
  CONSUMER_ORDER_STATUS_LABELS,
  CONSUMER_SESSION_STATUS_LABELS,
  type ConsumerCart,
  type ConsumerCartItem,
  type ConsumerOrder,
  type ConsumerMenuItem,
  type ConsumerSession,
} from "@restaurant/shared";

export function formatMoney(value: number): string {
  return `¥${(Math.round((value + Number.EPSILON) * 100) / 100).toFixed(2)}`;
}

export function orderStatusLabel(status: ConsumerOrder["status"]): string {
  return (CONSUMER_ORDER_STATUS_LABELS as Record<string, string>)[status] ?? status;
}

export function sessionStatusLabel(status: ConsumerSession["status"]): string {
  return (CONSUMER_SESSION_STATUS_LABELS as Record<string, string>)[status] ?? status;
}

/** 生成客户端幂等 opId（每次用户操作生成一次，重试复用） */
export function newOpId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** 菜单项起售展示价：基础价 + 最低规格差价（规格同价或单选按最低价提示，实际以服务端为准） */
export function menuItemFromPrice(item: ConsumerMenuItem): number {
  if (item.skus.length === 0) return item.price;
  const minAdjust = Math.min(...item.skus.map((s) => s.priceAdjust));
  return Math.round((item.price + minAdjust + Number.EPSILON) * 100) / 100;
}

/** 规格/选项弹窗实时预览单价（与后端 createOrderInTx 口径一致） */
export function previewUnitPrice(
  item: ConsumerMenuItem,
  skuId: string | null,
  optionIds: string[],
): number {
  const skuAdjust = item.skus.find((s) => s.id === skuId)?.priceAdjust ?? 0;
  const optionAdjust = item.optionGroups
    .flatMap((g) => g.options)
    .filter((o) => optionIds.includes(o.id))
    .reduce((sum, o) => sum + o.priceAdjust, 0);
  return Math.round((item.price + skuAdjust + optionAdjust + Number.EPSILON) * 100) / 100;
}

/** 单行小计 */
export function lineAmount(unitPrice: number, quantity: number): number {
  return Math.round((unitPrice * quantity + Number.EPSILON) * 100) / 100;
}

/** 购物车行选择摘要（规格 · 选项 · 备注） */
export function cartItemSummary(item: ConsumerCartItem): string {
  return [...(item.skuName ? [item.skuName] : []), ...item.optionNames].join(" / ");
}

/** 购物车可提交判断 */
export function canSubmitCart(cart: ConsumerCart | undefined): boolean {
  return !!cart && cart.itemCount > 0 && !cart.hasUnavailable;
}

/** 菜单项是否具备规格/选项弹层 */
export function needsOptionSheet(item: ConsumerMenuItem): boolean {
  return item.skus.length > 1 || item.optionGroups.length > 0;
}

/** 会话是否仍允许顾客点单 */
export function isSessionOrderable(session: { status: string; settings: { acceptingOrders: boolean } }): boolean {
  return session.status === "OPEN" && session.settings.acceptingOrders;
}
