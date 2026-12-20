import {
  CONSUMER_ORDER_STATUS_LABELS,
  CONSUMER_SESSION_STATUS_LABELS,
  type ConsumerCart,
  type ConsumerCartItem,
  type ConsumerOrder,
  type ConsumerMenuItem,
  type ConsumerMenuOptionGroup,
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

/** 规格/选项弹层的初始选择：必选单选组默认选第一项，其余默认不选 */
export function defaultOptionIds(item: Pick<ConsumerMenuItem, "optionGroups">): string[] {
  const ids: string[] = [];
  for (const group of item.optionGroups) {
    if (group.selectMode === "SINGLE" && group.required && group.options[0]) {
      ids.push(group.options[0].id);
    }
  }
  return ids;
}

/**
 * 切换单个选项：
 * - 单选组：点其他项替换；必选单选不可取消，选填单选再次点击可取消；
 * - 多选组：点击切换选中/取消。
 */
export function toggleOptionId(
  item: Pick<ConsumerMenuItem, "optionGroups">,
  selectedIds: string[],
  groupId: string,
  optionId: string,
): string[] {
  const group = item.optionGroups.find((g) => g.id === groupId);
  if (!group || !group.options.some((o) => o.id === optionId)) return selectedIds;
  if (group.selectMode === "SINGLE") {
    const already = selectedIds.includes(optionId);
    if (already) {
      return group.required ? selectedIds : selectedIds.filter((id) => id !== optionId);
    }
    return [
      ...selectedIds.filter((id) => !group.options.some((o) => o.id === id)),
      optionId,
    ];
  }
  return selectedIds.includes(optionId)
    ? selectedIds.filter((id) => id !== optionId)
    : [...selectedIds, optionId];
}

/** 返回第一个「必选但未选」的选项组，全部满足返回 null */
export function missingRequiredOptionGroup(
  item: Pick<ConsumerMenuItem, "optionGroups">,
  selectedIds: string[],
): ConsumerMenuOptionGroup | null {
  return (
    item.optionGroups.find(
      (g) => g.required && !g.options.some((o) => selectedIds.includes(o.id)),
    ) ?? null
  );
}

/** 菜单项是否具备规格/选项弹层 */
export function needsOptionSheet(item: ConsumerMenuItem): boolean {
  return item.skus.length > 1 || item.optionGroups.length > 0;
}

/** 会话是否仍允许顾客点单 */
export function isSessionOrderable(session: { status: string; settings: { acceptingOrders: boolean } }): boolean {
  return session.status === "OPEN" && session.settings.acceptingOrders;
}
