/**
 * KDS 展示域纯函数：等待时长、状态色标、按桌聚合、菜品平铺、轮换顺序。与 UI 框架无关，
 * 管理端 / 桌面第二屏 / 员工 App 共用一份，避免多端展示逻辑漂移。
 */
import { orderItemEffectiveQuantity, type KdsRotateOrder } from "../constants/index.js";
import type { KdsTicket } from "../schemas/kds.js";
import type { Order, OrderItem } from "../schemas/order.js";

/** 是否等叫：已标记等叫且尚未叫起 */
export function isHeldOrder(order: Pick<Order, "holdAt" | "calledAt">): boolean {
  return Boolean(order.holdAt) && !order.calledAt;
}

/** 等待分钟数：普通单从下单时间起算；等叫单不计时，叫起后从叫起时间重新起算 —— 只做提示，不催单 */
export function waitMinutes(order: Order, now: number = Date.now()): number {
  if (order.holdAt) {
    if (!order.calledAt) return 0;
    return Math.max(0, Math.floor((now - new Date(order.calledAt).getTime()) / 60_000));
  }
  return Math.max(0, Math.floor((now - new Date(order.createdAt).getTime()) / 60_000));
}

/** KDS 等待时长展示：超过 1 小时统一显示「60+ 分」，避免遗留长挂单出现几千分钟 */
export const KDS_WAIT_CAP_MINUTES = 60;
export function formatWaitMinutes(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  return safe >= KDS_WAIT_CAP_MINUTES ? `${KDS_WAIT_CAP_MINUTES}+ 分` : `${safe} 分`;
}

/** 工单状态色调（卡片边框 / 状态徽标），供各端套用自身设计令牌 */
export type KdsTone = "paid" | "preparing" | "other";
export function ticketTone(status: Order["status"]): KdsTone {
  if (status === "PREPARING") return "preparing";
  if (status === "PAID") return "paid";
  return "other";
}

/**
 * 等待分级（保留给旧版配色/测试）：大屏新版不再用颜色催促，等待时长一律中性灰。
 */
export type KdsWaitLevel = "calm" | "warn" | "late";
export const KDS_WAIT_WARN_MINUTES = 5;
export const KDS_WAIT_LATE_MINUTES = 10;

export function waitLevel(minutes: number): KdsWaitLevel {
  if (minutes >= KDS_WAIT_LATE_MINUTES) return "late";
  if (minutes >= KDS_WAIT_WARN_MINUTES) return "warn";
  return "calm";
}

/** 该行是否还有有效量（整行退掉的行不显示） */
export function isLiveItem(item: OrderItem): boolean {
  return orderItemEffectiveQuantity(item) > 0;
}

/** 该行是否仍待上桌：还有有效量，且未被员工标记已上（servedAt 为空） */
export function isPendingItem(item: OrderItem): boolean {
  return isLiveItem(item) && !item.servedAt;
}

/** 单行有效份数：称重行恒记 1 份，整行退掉记 0 */
function linePortion(item: OrderItem): number {
  const live = orderItemEffectiveQuantity(item) > 0;
  if (item.pricingType === "WEIGHTED") return live ? 1 : 0;
  return orderItemEffectiveQuantity(item);
}

/** 一个菜品行（大屏主卡逐行展示用）：已退满的行不会进入列表 */
export interface KdsDishLine {
  /** 行键：订单项 id */
  key: string;
  orderId: string;
  orderNo: string;
  goodsName: string;
  /** 规格 + 口味，一行展示；都没有为空串 */
  spec: string;
  /** 单菜备注（无则 null） */
  remark: string | null;
  /** 数量文案：计数行「× 2」；称重行「1.5 斤」；待员工录入金额时「待称重」 */
  quantityText: string;
  /** 数字份数（计数为有效数量，称重为 1） */
  portions: number;
  /** 是否加菜：该行来自本桌除最早一单之外的单 */
  added: boolean;
  /** 是否已上桌：员工 App 标记已上后为 true（大屏保留在原位，变灰划线；整桌全上后整桌下屏） */
  served: boolean;
  /** 是否来自等叫中订单：后厨暂不制作，大屏置灰并标「等叫」 */
  held: boolean;
  orderedAt: string;
}

/** 卡底备注行：只放整单备注（单菜备注内联跟在菜名后，不再集中卡底） */
export interface KdsRemarkLine {
  key: string;
  /** 备注归属标签：整单 / 菜品名 */
  label: string;
  text: string;
}

/** 后厨桌台状态：等叫 / 待出餐 / 上菜中（已上齐整桌下屏，不在此列） */
export const KDS_SERVICE_STATES = ["HELD", "WAITING", "SERVING"] as const;
export type KdsServiceState = (typeof KDS_SERVICE_STATES)[number];
export const KDS_SERVICE_STATE_LABELS: Record<KdsServiceState, string> = {
  HELD: "等叫",
  WAITING: "待出餐",
  SERVING: "上菜中",
};

/** 一桌的待做工单聚合。后厨按桌上菜：同桌多张单必须落在同一块。 */
export interface KdsTableGroup {
  /** 分组键：有桌号用桌号，外带/无桌用单号（外带单各自独立成组） */
  key: string;
  /** 桌号；外带/无桌为 null */
  tableNo: string | null;
  /** 牌面大标题：A01 / 外带 0006 */
  label: string;
  /** 当前桌人数（来自桌台会话；外带/无会话为空） */
  partySize: number | null;
  /** 后厨桌台状态（按已上/待上派生） */
  serviceState: KdsServiceState;
  /** 桌内工单，按 createdAt 升序（同桌上菜顺序） */
  tickets: KdsTicket[];
  ticketCount: number;
  /** 待做菜品行数（整行退掉的行不计） */
  dishCount: number;
  /** 待做份数合计（称重行记 1 份） */
  portionCount: number;
  /** 整桌全部菜品（按单时间、行号顺序；已上/未上状态由后续出餐时间戳扩展） */
  dishes: KdsDishLine[];
  /** 卡底备注：仅整单备注（按单时间顺序）；单菜备注见各行 dish.remark */
  remarks: KdsRemarkLine[];
  /** 该桌最早一张单的时间，桌间按它先到先做 */
  oldestAt: string;
  /** 该桌最长等待分钟数（取最早单，从下单时间起算） */
  waitMinutes: number;
  /** 与 waitMinutes 对应的颜色档位（旧版字段，保留兼容） */
  level: KdsWaitLevel;
  /** 桌内是否存在未收款单（先吃后付门店，后厨需知道这桌还没结账） */
  hasUnpaid: boolean;
}

/** 规格与口味合并成一行：规格在前，口味按「/」连接 */
export function describeItemSpec(item: OrderItem): string {
  const parts: string[] = [];
  if (item.skuName) parts.push(item.skuName);
  if (item.modifiersSnapshot?.length) {
    parts.push(item.modifiersSnapshot.map((m) => m.optionName).join(" / "));
  }
  return parts.join(" · ");
}

/** 数量文案：称重行显示「待称重」或重量+单位，计数行显示有效数量 */
export function formatItemQuantity(item: OrderItem): string {
  if (item.pricingType === "WEIGHTED") {
    const weight = item.weight === null || item.weight === undefined ? 0 : Number(item.weight);
    const effectiveAmount =
      Number(item.lineAmount ?? 0) - Number(item.voidedAmount ?? 0);
    if (!weight || effectiveAmount <= 0) return "待称重";
    return `${weight} ${item.unit}`;
  }
  return `× ${orderItemEffectiveQuantity(item)}`;
}

/** 工单行 → 菜品行 */
function toDishLine(item: OrderItem, order: Order, added: boolean): KdsDishLine {
  return {
    key: item.id,
    orderId: order.id,
    orderNo: order.orderNo,
    goodsName: item.goodsName,
    spec: describeItemSpec(item),
    remark: item.remark?.trim() ? item.remark.trim() : null,
    quantityText: formatItemQuantity(item),
    portions: linePortion(item),
    added,
    served: Boolean(item.servedAt),
    held: isHeldOrder(order),
    orderedAt: order.createdAt,
  };
}

/**
 * 工单 → 按桌分组。桌间默认按"最早单时间"升序，桌内按单时间升序；
 * 其他轮换顺序由 orderGroups() 按门店配置再排。
 */
export function groupTicketsByTable(
  tickets: readonly KdsTicket[],
  now: number = Date.now(),
): KdsTableGroup[] {
  const buckets = new Map<string, KdsTicket[]>();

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
    // 一桌还有任一道未上菜才上屏；全部已上齐的整桌从大屏消失（加菜新单生成后自然重新入队）
    if (!sorted.some((order) => (order.items ?? []).some(isPendingItem))) continue;
    const first = sorted[0]!;

    const dishes: KdsDishLine[] = [];
    const remarks: KdsRemarkLine[] = [];
    sorted.forEach((order, orderIdx) => {
      const orderRemark = order.remark?.trim();
      if (orderRemark) {
        remarks.push({ key: `order:${order.id}`, label: "整单", text: orderRemark });
      }
      // 已上的菜不隐藏：保留在原位由大屏置灰划线展示进度，只有整桌全上后才一起下屏
      const liveItems = (order.items ?? []).filter(isLiveItem);
      // 同一张单内完全相同的行（同菜/同规格/同备注）合并份数；跨单永不合并——
      // 后下的单是"加菜"，必须另起一行追加在后面并带「加」标记，不能累加成 ×3。
      const inOrder = new Map<string, KdsDishLine>();
      for (const item of liveItems) {
        const added = orderIdx > 0;
        const line = toDishLine(item, order, added);
        // 称重行不合并（重量各不相同）
        if (item.pricingType === "WEIGHTED") {
          dishes.push(line);
          continue;
        }
        const sig = [line.goodsName, line.spec, line.remark ?? "", item.unit ?? "", line.served ? "S" : "P"].join(
          "\u0001",
        );
        const merged = inOrder.get(sig);
        if (merged) {
          merged.portions += line.portions;
          merged.quantityText = `× ${merged.portions}`;
        } else {
          inOrder.set(sig, line);
          dishes.push(line);
        }
      }
    });

    // 整桌菜全被退掉（没有任何可做的菜）时不上大屏，避免后厨看到空桌占位
    if (dishes.length === 0) continue;

    const liveRows = sorted.flatMap((order) => (order.items ?? []).filter(isPendingItem));
    const activeOrders = sorted.filter((order) => !isHeldOrder(order));
    const activePending = activeOrders.some((order) => (order.items ?? []).some(isPendingItem));
    const serviceState: KdsServiceState =
      liveRows.length > 0 && !activePending ? "HELD" : dishes.some((dish) => dish.served) ? "SERVING" : "WAITING";
    const waitBase = activeOrders[0] ?? first;
    const waited = activeOrders.length > 0 ? waitMinutes(waitBase, now) : 0;
    const waitStartAt = activeOrders.length > 0 ? (waitBase.calledAt ?? waitBase.createdAt) : first.createdAt;

    groups.push({
      key,
      tableNo: first.tableNo ?? null,
      label: first.tableNo
        ? first.tableNo
        : `${first.dineType === "TAKEOUT" ? "外带" : "无桌"} ${first.orderNo.slice(-4)}`,
      partySize: first.partySize ?? null,
      serviceState,
      tickets: sorted,
      ticketCount: sorted.length,
      dishCount: liveRows.length,
      portionCount: liveRows.reduce((sum, item) => sum + linePortion(item), 0),
      dishes,
      remarks,
      oldestAt: waitStartAt,
      waitMinutes: waited,
      level: waitLevel(waited),
      hasUnpaid: sorted.some((order) => order.status === "CREATED"),
    });
  }

  return groups.sort(compareFifo);
}

/** 先到先做：最早单时间升序；同一时刻有桌号的排前面 */
function compareFifo(a: KdsTableGroup, b: KdsTableGroup): number {
  const diff = new Date(a.oldestAt).getTime() - new Date(b.oldestAt).getTime();
  if (diff !== 0) return diff;
  return (a.tableNo ? 0 : 1) - (b.tableNo ? 0 : 1);
}

/** 桌号自然序：A2 在 A10 之前；无桌号（外带）恒排最后 */
function compareTableNo(a: KdsTableGroup, b: KdsTableGroup): number {
  if (a.tableNo === null && b.tableNo === null) return compareFifo(a, b);
  if (a.tableNo === null) return 1;
  if (b.tableNo === null) return -1;
  const cmp = a.tableNo.localeCompare(b.tableNo, "zh-CN", { numeric: true, sensitivity: "base" });
  return cmp !== 0 ? cmp : compareFifo(a, b);
}

/** 按门店配置的轮换顺序排列桌组（FIFO=先到先做；TABLE=按桌号，外带最后） */
export function orderGroups(
  groups: readonly KdsTableGroup[],
  order: KdsRotateOrder,
): KdsTableGroup[] {
  return [...groups].sort(order === "TABLE" ? compareTableNo : compareFifo);
}

/** 下一张要展示的桌：到末尾回到第一张（空队列恒为 0） */
export function nextRotationIndex(current: number, total: number): number {
  if (total <= 0) return 0;
  return (Math.max(current, 0) + 1) % total;
}

/** 左侧菜品/备注自动滚动默认节奏（px/s），与轮换停留共同使用 */
export const KDS_SCROLL_DEFAULT_SPEED = 24;
export const KDS_REMARK_SCROLL_SPEED = 18;
/** 内容放不下时，轮换至少等滚动到底并停留一段时间；极端长单设置可读上限 */
export const KDS_SCROLL_START_DELAY_MS = 400;
export const KDS_SCROLL_BOTTOM_PAUSE_MS = 1600;
export const KDS_ROTATION_SAFETY_MS = 400;
export const KDS_ROTATION_MAX_DWELL_MS = 24_000;
export const KDS_SCROLL_MAX_SPEED = 56;

export interface KdsRotationPlanInput {
  /** 左侧内容溢出高度（scrollHeight - clientHeight），<=1 视为无需滚动 */
  scrollDistance: number;
  /** 门店配置的基础停留时长（毫秒），作为每桌最短停留 */
  baseDwellMs: number;
  startDelayMs?: number;
  bottomPauseMs?: number;
  safetyMs?: number;
  normalSpeedPxPerSec?: number;
  maxSpeedPxPerSec?: number;
  maxDwellMs?: number;
}

export interface KdsRotationPlan {
  /** 本桌实际停留时长：至少 baseDwellMs；内容溢出时保证滚到底再留看尾行的时间 */
  dwellMs: number;
  /** 本桌滚动速度：正常 24px/s；极端长单在可读上限内自适应提速 */
  speedPxPerSec: number;
}

/**
 * 内容感知轮换计划：
 * - 内容放得下 → 按门店配置停留；
 * - 内容超出一屏 → 按滚动距离延长停留，覆盖「启动延迟 + 滚到底 + 底部停留 + 安全余量」；
 * - 停留不超过可读上限（默认 24s）；超过时仅对本桌自适应提速，最高 56px/s，避免全局加快。
 */
export function planKdsRotation(input: KdsRotationPlanInput): KdsRotationPlan {
  const baseDwellMs = Math.max(0, input.baseDwellMs);
  const startDelayMs = Math.max(0, input.startDelayMs ?? KDS_SCROLL_START_DELAY_MS);
  const bottomPauseMs = Math.max(0, input.bottomPauseMs ?? KDS_SCROLL_BOTTOM_PAUSE_MS);
  const safetyMs = Math.max(0, input.safetyMs ?? KDS_ROTATION_SAFETY_MS);
  const normalSpeed = Math.max(1, input.normalSpeedPxPerSec ?? KDS_SCROLL_DEFAULT_SPEED);
  const maxSpeed = Math.max(normalSpeed, input.maxSpeedPxPerSec ?? KDS_SCROLL_MAX_SPEED);
  const maxDwellMs = Math.max(baseDwellMs, input.maxDwellMs ?? KDS_ROTATION_MAX_DWELL_MS);

  const distance = Math.max(0, input.scrollDistance);
  if (distance <= 1) {
    return { dwellMs: baseDwellMs, speedPxPerSec: normalSpeed };
  }

  const overheadMs = startDelayMs + bottomPauseMs + safetyMs;
  const naturalDwellMs = overheadMs + (distance / normalSpeed) * 1000;
  if (naturalDwellMs <= maxDwellMs) {
    return {
      dwellMs: Math.max(baseDwellMs, Math.ceil(naturalDwellMs)),
      speedPxPerSec: normalSpeed,
    };
  }

  // 超过上限：在可读速度范围内只给这一桌提速，仍然先保证滚到底 + 尾部停留
  const scrollBudgetMs = Math.max(1, maxDwellMs - overheadMs);
  const neededSpeed = (distance / scrollBudgetMs) * 1000;
  const speedPxPerSec = Math.min(maxSpeed, Math.max(normalSpeed, neededSpeed));
  return { dwellMs: maxDwellMs, speedPxPerSec };
}

/**
 * 数据刷新后定位当前展示桌：
 * 1) 当前桌仍在队列里 → 留在原桌（不因别的桌进出而跳走）；
 * 2) 当前桌已出队（已上齐/撤单）→ 落到它后面那张（越界则回到第 1 张）。
 */
export function locateAfterRefresh(
  keys: readonly string[],
  activeKey: string | null,
  previousIndex: number,
): number {
  if (keys.length === 0) return 0;
  if (activeKey) {
    const found = keys.indexOf(activeKey);
    if (found >= 0) return found;
    return Math.min(Math.max(previousIndex, 0), keys.length - 1);
  }
  return Math.min(Math.max(previousIndex, 0), keys.length - 1);
}

/** 该事件是否属于指定门店（两端收到广播后据此决定是否刷新） */
export function eventMatchesStore(
  payload: { storeId?: string | null } | null | undefined,
  storeId: string,
): boolean {
  return payload?.storeId === storeId;
}

/**
 * 实时事件 → 需要刷新的范围。
 * - 工单新单/变更 → tickets；
 * - 大屏配置变更 → config（重取 GET /kds/config，即时套用新节奏）；
 * - 其他事件返回 null。
 */
export type KdsRealtimeScope = "tickets" | "config";
export function mapKdsEvent(event: string): KdsRealtimeScope[] | null {
  switch (event) {
    case "kds:ticket:new":
    case "kds:ticket:changed":
      return ["tickets"];
    case "kds:config:changed":
      return ["config"];
    default:
      return null;
  }
}
