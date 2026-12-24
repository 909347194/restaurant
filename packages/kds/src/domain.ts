/**
 * KDS 展示域纯函数：等待时长、状态色标。与 UI 框架无关，两端共用，避免两份展示逻辑漂移。
 * KDS 核心职责是"把顾客订单讲清楚"——这些函数服务于"理解订单"，不是流程管理。
 */
import {
  orderItemEffectiveQuantity,
  type KdsTicketEventPayload,
  type Order,
  type OrderItem,
} from "@restaurant/shared";

/** 等待分钟数：从已收款时间算起（未收款回退创建时间），钳到 0 */
export function waitMinutes(order: Order, now: number = Date.now()): number {
  const from = order.paidAt ?? order.createdAt;
  return Math.max(0, Math.floor((now - new Date(from).getTime()) / 60_000));
}

/** 工单状态色调（卡片边框 / 状态徽标），供各端套用自身设计令牌 */
export type KdsTone = "paid" | "preparing" | "other";
export function ticketTone(status: Order["status"]): KdsTone {
  if (status === "PREPARING") return "preparing";
  if (status === "PAID") return "paid";
  return "other";
}

/**
 * 等待分级：后厨大屏挂在 2–3 米外，靠颜色判断"哪桌该催了"。
 * 阈值是常量而非门店配置——一期全店同一节奏，避免过早引入配置面。
 */
export type KdsWaitLevel = "calm" | "warn" | "late";
export const KDS_WAIT_WARN_MINUTES = 5;
export const KDS_WAIT_LATE_MINUTES = 10;

export function waitLevel(minutes: number): KdsWaitLevel {
  if (minutes >= KDS_WAIT_LATE_MINUTES) return "late";
  if (minutes >= KDS_WAIT_WARN_MINUTES) return "warn";
  return "calm";
}

/**
 * 一桌的待做工单聚合。
 * 后厨按桌上菜：同一桌的多张单（先吃后付时常见"落单→加菜"）必须落在同一块，
 * 否则一次上菜要在四列卡片里来回找。
 */
export interface KdsTableGroup {
  /** 分组键：有桌号用桌号，外带/无桌用单号（外带单各自独立成组） */
  key: string;
  /** 桌号；外带/无桌为 null */
  tableNo: string | null;
  /** 牌面大标题：A01 / 外带 0006 */
  label: string;
  /** 桌内工单，按 createdAt 升序（同桌上菜顺序） */
  tickets: Order[];
  ticketCount: number;
  /** 待做菜品行数（整行退掉的行不计） */
  dishCount: number;
  /** 待做份数合计（称重行记 1 份） */
  portionCount: number;
  /** 该桌最早一张单的时间，桌间按它先到先做 */
  oldestAt: string;
  /** 该桌最长等待分钟数（取最早单） */
  waitMinutes: number;
  /** 与 waitMinutes 对应的颜色档位 */
  level: KdsWaitLevel;
  /** 桌内是否存在未收款单（先吃后付门店，后厨需知道这桌还没结账） */
  hasUnpaid: boolean;
}

/** 单行有效份数：称重行恒记 1 份，整行退掉记 0 */
function linePortion(item: OrderItem): number {
  const live = orderItemEffectiveQuantity(item) > 0;
  if (item.pricingType === "WEIGHTED") return live ? 1 : 0;
  return orderItemEffectiveQuantity(item);
}

/** 该行是否还有待做的量（整行退掉的行不显示） */
export function isLiveItem(item: OrderItem): boolean {
  return orderItemEffectiveQuantity(item) > 0;
}

/**
 * 工单 → 按桌分组。桌间按"最早单时间"升序（先到先做），桌内按单时间升序。
 * 纯函数：不依赖 Vue / DOM，两端共用，避免管理端与第二屏的桌序漂移。
 */
export function groupTicketsByTable(
  tickets: readonly Order[],
  now: number = Date.now(),
): KdsTableGroup[] {
  const buckets = new Map<string, Order[]>();

  for (const ticket of tickets) {
    const key = ticket.tableNo ? `table:${ticket.tableNo}` : `order:${ticket.id}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(ticket);
    else buckets.set(key, [ticket]);
  }

  const groups: KdsTableGroup[] = [];
  for (const [key, list] of buckets) {
    const sorted = [...list].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
    const first = sorted[0]!;
    const liveRows = sorted.flatMap((order) => (order.items ?? []).filter(isLiveItem));

    groups.push({
      key,
      tableNo: first.tableNo ?? null,
      label: first.tableNo
        ? first.tableNo
        : `${first.dineType === "TAKEOUT" ? "外带" : "无桌"} ${first.orderNo.slice(-4)}`,
      tickets: sorted,
      ticketCount: sorted.length,
      dishCount: liveRows.length,
      portionCount: liveRows.reduce((sum, item) => sum + linePortion(item), 0),
      oldestAt: first.createdAt,
      waitMinutes: waitMinutes(first, now),
      level: waitLevel(waitMinutes(first, now)),
      hasUnpaid: sorted.some((order) => order.status === "CREATED"),
    });
  }

  return groups.sort((a, b) => {
    const diff = new Date(a.oldestAt).getTime() - new Date(b.oldestAt).getTime();
    if (diff !== 0) return diff;
    // 同一时刻下单时，有桌号的排前面，外带靠后
    return (a.tableNo ? 0 : 1) - (b.tableNo ? 0 : 1);
  });
}

/** 该事件是否属于指定门店（两端收到广播后据此决定是否刷新） */
export function eventMatchesStore(payload: KdsTicketEventPayload, storeId: string): boolean {
  return payload.storeId === storeId;
}

/**
 * 实时事件 → 需要刷新的范围。KDS 只关心本店工单队列，新单与状态变更都刷新同一份数据。
 * 返回 null 表示与本域无关（如顾客端事件），壳层可忽略。
 */
export type KdsRealtimeScope = "tickets";
export function mapKdsEvent(event: string): KdsRealtimeScope[] | null {
  switch (event) {
    case "kds:ticket:new":
    case "kds:ticket:changed":
      return ["tickets"];
    default:
      return null;
  }
}
