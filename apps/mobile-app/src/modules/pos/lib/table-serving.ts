/**
 * 桌台展示态（App 门店页 / 桌台详情共用）：
 * 物理占用由桌会话状态决定，出餐进度由会话 serving（后端按订单行实时派生）决定。
 * 不存桌台状态字段——加菜/退菜/取消后状态自动回流，不会出现双写不一致。
 */
import type { Order, OrderItem, TableSession, TableServingSummary } from "@restaurant/shared";

export type TableDisplayState = "IDLE" | "OPENED" | "HELD" | "SERVING" | "SERVED" | "TO_CLEAR";

export const TABLE_DISPLAY_STATE_LABELS: Record<TableDisplayState, string> = {
  IDLE: "空闲",
  OPENED: "已开台",
  HELD: "等叫",
  SERVING: "出餐中",
  SERVED: "已上齐",
  TO_CLEAR: "待清台",
};

/** 派生桌台展示态：待清台优先（SETTLED 是待清台占用态）；OPEN 再看是否已有订单/是否上齐 */
export function deriveTableDisplayState(
  session: Pick<TableSession, "status" | "serving"> | null | undefined,
): TableDisplayState {
  if (!session) return "IDLE";
  if (session.status === "SETTLED") return "TO_CLEAR";
  if (session.status !== "OPEN") return "IDLE";
  switch (session.serving?.state) {
    case "HELD":
      return "HELD";
    case "SERVING":
      return "SERVING";
    case "SERVED":
      return "SERVED";
    default:
      return "OPENED";
  }
}

/** 桌卡左下角一行摘要：优先出餐进度，没有有效菜时回落到已点单数 */
export function tableServingSummaryText(
  session: Pick<TableSession, "status" | "serving" | "orderCount">,
): string {
  const state = deriveTableDisplayState(session);
  const serving = session.serving;
  if (state === "HELD") {
    return `等叫中 · 待上 ${serving.pending} 道`;
  }
  if (state === "SERVING") {
    return serving.pending > 0
      ? `待上 ${serving.pending} 道 · 已上 ${serving.served}/${serving.total}`
      : `已上 ${serving.served}/${serving.total} 道`;
  }
  if (state === "SERVED") return `已上 ${serving.total}/${serving.total} 道`;
  if (state === "OPENED") return session.orderCount > 0 ? `已点 ${session.orderCount} 单` : "尚未点单";
  // 待清台：保留出餐口径，让清台前知道菜是否已上齐
  if (state === "TO_CLEAR") {
    if (serving.state === "SERVED") return "已上齐 · 待清台";
    if (serving.state === "HELD") return `等叫 ${serving.pending} 道 · 待清台`;
    if (serving.state === "SERVING") return `待上 ${serving.pending} 道 · 待清台`;
  }
  if (session.orderCount > 0) return `已点 ${session.orderCount} 单`;
  return "待清台";
}

/** 有效行数量（整行退掉为 0，不计入出餐） */
export function effectiveQuantity(item: Pick<OrderItem, "quantity" | "voidedQuantity">): number {
  return Math.max(0, item.quantity - (item.voidedQuantity ?? 0));
}

/** 订单是否处于「等叫且尚未叫起」：后厨尚未开始制作，不能标记上菜 */
export function isOrderOnKitchenHold(order: Pick<Order, "holdAt" | "calledAt">): boolean {
  return Boolean(order.holdAt) && !order.calledAt;
}

/**
 * 拆分待上菜行：可上菜 vs 仍等叫中。
 *
 * 等叫单在叫起前后厨不会制作，这些行不能出现在「上菜 / 全部上齐」的提交范围里；
 * 但它们在口径上仍是待上菜，必须继续计入桌台出餐进度，直至叫起并上齐。
 */
export function splitPendingServingItems(orders: readonly Order[]): {
  servable: OrderItem[];
  held: OrderItem[];
} {
  const servable: OrderItem[] = [];
  const held: OrderItem[] = [];
  for (const order of orders) {
    if (order.status === "CANCELLED") continue;
    const target = isOrderOnKitchenHold(order) ? held : servable;
    for (const item of order.items ?? []) {
      if (effectiveQuantity(item) > 0 && !item.servedAt) target.push(item);
    }
  }
  return { servable, held };
}

/**
 * 菜品行分三组（保持原顺序）：待上 → 已上 → 已退。
 *
 * 上菜时最该看到的是「还没上的」，已上的沉到下面还能撤销，退掉的垫底只作留痕；
 * 不再让员工在已上/未上之间来回扫描找下一道。
 */
export function groupServingRows<T extends Pick<OrderItem, "quantity" | "voidedQuantity" | "servedAt">>(
  items: readonly T[],
): { pending: T[]; served: T[]; voided: T[] } {
  const pending: T[] = [];
  const served: T[] = [];
  const voided: T[] = [];
  for (const item of items) {
    if (effectiveQuantity(item) === 0) voided.push(item);
    else if (item.servedAt) served.push(item);
    else pending.push(item);
  }
  return { pending, served, voided };
}

/** 本地乐观改这一批行的上菜状态（不动订单状态机；时间戳/操作人只用于展示） */
export function patchItemsServed(
  orders: readonly Order[],
  itemIds: readonly string[],
  served: boolean,
  servedByName: string | null,
  now = new Date(),
): Order[] {
  const target = new Set(itemIds);
  const servedAt = served ? now.toISOString() : null;
  return orders.map((order) => {
    if (!order.items?.some((item) => target.has(item.id))) return order;
    return {
      ...order,
      items: order.items.map((item) =>
        target.has(item.id)
          ? { ...item, servedAt, servedByName: served ? servedByName : null }
          : item,
      ),
    };
  });
}

/**
 * 本地重算出餐汇总（口径与后端 `aggregateServingBySessions` 一致：按有效行计数，取消单不计）。
 * 仅用于乐观显示，服务端返回后以服务端为准；等叫态在没有新信息时沿用上一次的 state。
 */
export function mergeServing(
  prev: TableServingSummary,
  orders: readonly Order[],
): TableServingSummary {
  let total = 0;
  let served = 0;
  for (const order of orders) {
    if (order.status === "CANCELLED") continue;
    for (const item of order.items ?? []) {
      if (effectiveQuantity(item) === 0) continue;
      total += 1;
      if (item.servedAt) served += 1;
    }
  }
  const pending = Math.max(0, total - served);
  const state: TableServingSummary["state"] =
    total === 0 ? "NONE" : pending === 0 ? "SERVED" : prev.state === "HELD" ? "HELD" : "SERVING";
  return { state, total, served, pending };
}

/**
 * 用最新订单替换分页列表缓存里的同一单（外带列表缓存是 `{list,total}`，不是数组）。
 * 找不到该单时原样返回，不做插入，避免把不在当前筛选里的单塞进列表。
 */
export function patchOrderInPage<T extends { list: Order[]; total: number }>(
  page: T | undefined,
  order: Order,
): T | undefined {
  if (!page) return page;
  if (!page.list.some((item) => item.id === order.id)) return page;
  return { ...page, list: page.list.map((item) => (item.id === order.id ? order : item)) };
}

/** 单张订单（外带单）的出餐汇总：口径同桌台汇总，按有效行计数 */
export function singleOrderServing(order: Order | null | undefined): TableServingSummary {
  return mergeServing({ state: "NONE", total: 0, served: 0, pending: 0 }, order ? [order] : []);
}
