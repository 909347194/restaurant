import {
  CONSUMER_ORDER_STATUS_LABELS,
  CONSUMER_PAY_AT_CASHIER_NOTICE,
  CONSUMER_SESSION_STATUS_LABELS,
  CONSUMER_WAITING_PAY_LABEL,
  ERROR_CODES,
  TABLE_SESSION_PARTY_SIZE_MAX,
  TABLE_SESSION_PARTY_SIZE_MIN,
} from "@restaurant/shared/constants";
import { resolveTopCategoryId, topLevelCategories } from "@restaurant/shared";
import type {
  ConsumerCart,
  ConsumerCartItem,
  ConsumerMenu,
  ConsumerMenuItem,
  ConsumerSessionSettings,
  ConsumerMenuOptionGroup,
  ConsumerOrder,
  ConsumerSession,
} from "@restaurant/shared";

/**
 * 解析「其他人数」输入（兼容 input type=number 把 v-model 自动转成 number 的情况）：
 * 只接受纯数字整数且在 1–99；空白/小数/负数/超上限/非数字返回 null。
 */
export function parsePartySizeInput(raw: unknown): number | null {
  const text = String(raw ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  if (!Number.isInteger(n) || n < TABLE_SESSION_PARTY_SIZE_MIN || n > TABLE_SESSION_PARTY_SIZE_MAX) {
    return null;
  }
  return n;
}

/** 是否展示「其他人数」输入错误态：还没输入时不标红，输入了但不合法才标红 */
export function isPartySizeInputInvalid(raw: unknown): boolean {
  const text = String(raw ?? "").trim();
  return text !== "" && parsePartySizeInput(raw) === null;
}

export function formatMoney(value: number): string {
  return `¥${(Math.round((value + Number.EPSILON) * 100) / 100).toFixed(2)}`;
}

/** 单价带单位展示：称重菜「¥58.00/斤」「¥58.00/千克」，计件菜「¥28.00/份」 */
export function formatPricePerUnit(price: number, unit: string): string {
  return `${formatMoney(price)}/${unit || "份"}`;
}

/** 接口展示辅助：识别称重菜（菜单/购物车/订单项通用） */
export function isWeightedPricing(pricingType?: string | null): boolean {
  return pricingType === "WEIGHTED";
}

/**
 * 称重菜是否待员工录入金额：weight 为空或有效金额 <=0。
 * 顾客下单后处于此状态，页面金额位置展示「待服务员称重」，不能催付。
 */
export function isPendingWeight(item: {
  pricingType?: string | null;
  weight?: number | null;
  lineAmount?: number | null;
}): boolean {
  if (!isWeightedPricing(item.pricingType)) return false;
  const hasWeight = item.weight !== null && item.weight !== undefined && item.weight > 0;
  return !hasWeight || (item.lineAmount ?? 0) <= 0;
}

/** 称重数量文案：待称重 / 「1.5 斤」 */
export function formatWeightQuantity(
  item: { pricingType?: string | null; weight?: number | null; lineAmount?: number | null },
  unit = "斤",
): string {
  if (isPendingWeight(item)) return "待称重";
  return `${item.weight} ${unit}`;
}

/** 顾客端「上菜安排」文案：不使用「等叫 / 叫起」等后厨术语 */
export const CONSUMER_HOLD_NOW_LABEL = "现在上菜";
export const CONSUMER_HOLD_LATER_LABEL = "稍后上菜";
/** 顾客订单页起菜确认层的两个选择：留在稍后上菜 / 直接让后厨开始制作 */
export const CONSUMER_CALL_UP_LATER_LABEL = "先等会再出餐";
export const CONSUMER_CALL_UP_NOW_LABEL = "立即出餐";

type OrderHoldFields = {
  status: ConsumerOrder["status"];
  holdAt?: string | null;
  calledAt?: string | null;
};

const ACTIVE_ORDER_STATUSES = new Set<ConsumerOrder["status"]>(["CREATED", "PAID", "PREPARING"]);

/** 进行中且已选稍后上菜、服务员尚未确认叫起：后厨暂不制作 */
export function isHeldOrder(order: OrderHoldFields): boolean {
  return ACTIVE_ORDER_STATUSES.has(order.status) && Boolean(order.holdAt) && !order.calledAt;
}

/** 本桌仍在等待通知服务员开始制作的订单轮次 */
export function heldOrdersOf<T extends OrderHoldFields>(orders: readonly T[]): T[] {
  return orders.filter(isHeldOrder);
}

/** 已叫起、等待后厨流转为制作中的订单（叫起后仍有明确进度，避免状态从「稍后上菜」退回「已下单」） */
export function isCalledUpAwaitingKitchen(order: OrderHoldFields): boolean {
  return (
    ACTIVE_ORDER_STATUSES.has(order.status) &&
    order.status !== "PREPARING" &&
    Boolean(order.holdAt) &&
    Boolean(order.calledAt)
  );
}

export function orderStatusLabel(status: ConsumerOrder["status"]): string {
  return (CONSUMER_ORDER_STATUS_LABELS as Record<string, string>)[status] ?? status;
}

/**
 * 顾客视角订单状态：在通用状态基础上按出餐时机与上菜安排修正。
 * - 稍后上菜中：明确显示「稍后上菜」，不再与「已下单」叠成两个互相打架的标签；
 * - 已通知并叫起后仍处于已下单/已付款：显示「制作中」，避免状态从「稍后上菜」倒退；
 * - 先付款后制作（ON_PAY）的未付款订单显示「待前台付款」，不让顾客误以为后厨已开始做。
 */
export function customerOrderStatusLabel(
  order: Pick<ConsumerOrder, "status" | "unpaidAmount"> & Partial<Pick<ConsumerOrder, "holdAt" | "calledAt">>,
  orderTiming?: ConsumerSessionSettings["orderTiming"] | null,
): string {
  if (isHeldOrder(order)) return CONSUMER_HOLD_LATER_LABEL;
  if (order.status === "CREATED" && orderTiming === "ON_PAY" && order.unpaidAmount > 0) {
    return CONSUMER_WAITING_PAY_LABEL;
  }
  if (isCalledUpAwaitingKitchen(order)) return "制作中";
  return orderStatusLabel(order.status);
}

/** 门店出单时机对应的顾客付款提示（先付款后制作门店持续提示；先做后付返回 null） */
export function orderTimingNotice(
  orderTiming?: ConsumerSessionSettings["orderTiming"] | null,
): string | null {
  return orderTiming === "ON_PAY" ? CONSUMER_PAY_AT_CASHIER_NOTICE : null;
}

/** 单笔订单的付款引导：ON_PAY 未付款时提示去前台付款，付款后才出后厨单 */
export function orderPaymentHint(
  order: Pick<ConsumerOrder, "status" | "unpaidAmount">,
  orderTiming?: ConsumerSessionSettings["orderTiming"] | null,
): string | null {
  if (orderTiming === "ON_PAY" && order.status === "CREATED" && order.unpaidAmount > 0) {
    return "请到前台/收银台付款，付款后开始制作";
  }
  return null;
}

export function sessionStatusLabel(status: ConsumerSession["status"]): string {
  return (CONSUMER_SESSION_STATUS_LABELS as Record<string, string>)[status] ?? status;
}

/** 生成客户端幂等 opId（每次用户操作生成一次，重试复用）；带 consumer: 命名空间避免与其他端撞键 */
export function newOpId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return `consumer:${c.randomUUID()}`;
  return `consumer:op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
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

/**
 * 菜单实时刷新后校准弹层内已选规格/选项（H5 与小程序共用）：
 * - 已选 SKU 被下架/删除时回退到第一个可选规格（没有规格则 null）；
 * - 移除已不存在的选项 ID，避免提交服务端已不认识的选项；
 * - 新增的必选单选组若尚未选中任何项，自动补默认第一项；
 * - 其余用户已做且仍有效的选择保持不变。
 */
export function reconcileOptionSelection(
  item: Pick<ConsumerMenuItem, "skus" | "optionGroups">,
  skuId: string | null,
  selectedIds: readonly string[],
): { skuId: string | null; optionIds: string[] } {
  const nextSkuId = skuId && item.skus.some((sku) => sku.id === skuId) ? skuId : (item.skus[0]?.id ?? null);
  const validOptionIds = new Set(
    item.optionGroups.flatMap((group) => group.options.map((option) => option.id)),
  );
  let optionIds = selectedIds.filter((id) => validOptionIds.has(id));
  for (const group of item.optionGroups) {
    if (
      group.selectMode === "SINGLE" &&
      group.required &&
      group.options[0] &&
      !group.options.some((option) => optionIds.includes(option.id))
    ) {
      optionIds = [...optionIds, group.options[0].id];
    }
  }
  return { skuId: nextSkuId, optionIds };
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

export interface ConsumerMenuCategoryGroup {
  id: string;
  name: string;
  /** 该顶级分类下出现菜品的子分类（按树顺序），供二级标签导航使用 */
  subGroups: Array<{ id: string; name: string; sortOrder: number }>;
  items: ConsumerMenuItem[];
}

/**
 * 菜单分类分组（H5 与小程序共用，保证两壳展示顺序完全一致）：
 * - 支持多级分类树：菜品沿 parentId 归到其顶级祖先分组（父分类为一级导航，子分类作二级标签）；
 * - 按顶级分类树顺序输出「有菜的分组」，保留菜品在 items 中的原有顺序；
 * - categoryId 为空或指向已不存在分类的菜品统一归入末尾「其他」。
 */
export function groupConsumerMenu(
  menu: Pick<ConsumerMenu, "categories" | "items">,
): ConsumerMenuCategoryGroup[] {
  const categories = menu.categories;
  const topOf = (id: string | null | undefined): string | null =>
    resolveTopCategoryId(id, categories);

  const itemsByTop = new Map<string, ConsumerMenuItem[]>();
  const usedSubIds = new Set<string>();
  for (const item of menu.items) {
    const key = topOf(item.categoryId) ?? "other";
    if (!itemsByTop.has(key)) itemsByTop.set(key, []);
    itemsByTop.get(key)!.push(item);
    if (item.categoryId && item.categoryId !== key) usedSubIds.add(item.categoryId);
  }

  const ordered: ConsumerMenuCategoryGroup[] = [];
  for (const category of topLevelCategories(categories)) {
    const items = itemsByTop.get(category.id);
    if (!items?.length) continue;
    const subGroups = categories
      .filter((c) => topOf(c.id) === category.id && usedSubIds.has(c.id))
      .map((c) => ({ id: c.id, name: c.name, sortOrder: c.sortOrder }));
    ordered.push({ id: category.id, name: category.name, subGroups, items });
  }
  const other = itemsByTop.get("other");
  if (other?.length) ordered.push({ id: "other", name: "其他", subGroups: [], items: other });
  return ordered;
}

export interface ConsumerOrderStatusCounts {
  active: number;
  preparing: number;
  done: number;
}

/** 订单轮次进度统计（H5 与小程序订单页共用） */
export function countConsumerOrderStatuses(
  orders: readonly Pick<ConsumerOrder, "status">[],
): ConsumerOrderStatusCounts {
  const counts: ConsumerOrderStatusCounts = { active: 0, preparing: 0, done: 0 };
  for (const order of orders) {
    if (order.status === "CREATED" || order.status === "PAID") counts.active += 1;
    else if (order.status === "PREPARING") counts.preparing += 1;
    else if (order.status === "COMPLETED") counts.done += 1;
  }
  return counts;
}

/**
 * 游客凭据是否过期：默认提前 10 秒视为失效，避免请求发出瞬间刚好过期。
 * 缺少 expiresAt 视为不过期（兼容旧本地数据）；无法解析的时间视为已过期。
 */
export function isCredentialExpired(
  expiresAt: string | null | undefined,
  now: number = Date.now(),
  skewMs: number = 10_000,
): boolean {
  if (!expiresAt) return false;
  const time = new Date(expiresAt).getTime();
  if (Number.isNaN(time)) return true;
  return time <= now + skewMs;
}

export interface ConsumerQrErrorCopy {
  title: string;
  hint: string;
}

/** 桌码解析（qr/resolve）错误码 → 统一用户文案（H5 与小程序扫码页共用） */
export function qrResolveErrorCopy(code: number | null | undefined): ConsumerQrErrorCopy {
  switch (code) {
    case ERROR_CODES.SELF_OPEN_DISABLED:
      return { title: "请先让服务员开台", hint: "开台后重新扫描同一张桌码即可点单" };
    case ERROR_CODES.CONSUMER_ORDERING_DISABLED:
      return { title: "本店暂未开放扫码点单", hint: "请直接联系服务员为您点单" };
    case ERROR_CODES.CONSUMER_ORDERING_PAUSED:
      return { title: "本店暂时停止接单", hint: "请稍后再试，或联系服务员" };
    case ERROR_CODES.TABLE_PENDING_CLEAN:
      return { title: "该桌正在结账清台", hint: "请稍候片刻后重新扫码，或联系服务员" };
    case ERROR_CODES.FORBIDDEN:
      return { title: "桌码无效或已失效", hint: "请扫描桌台上最新的二维码" };
    default:
      return { title: "暂时无法进入点单", hint: "请检查网络或重新扫描桌台二维码" };
  }
}

export type SessionBlockCopyStyle = "compact" | "detail";

/** 当前桌会话不可点单原因（可点单返回空串）；compact 用于菜单/状态提示，detail 用于购物车与按钮 */
export function sessionOrderBlockReason(
  session: { status: ConsumerSession["status"]; settings: { acceptingOrders: boolean } },
  style: SessionBlockCopyStyle = "detail",
): string {
  if (session.status === "SETTLED") {
    return style === "compact" ? "已结账，待清台" : "本桌已结账，暂不能继续下单；如需加菜请联系服务员";
  }
  if (session.status !== "OPEN") {
    return style === "compact" ? "本次用餐已结束" : "本次用餐已结束，请重新扫码";
  }
  if (!session.settings.acceptingOrders) {
    return style === "compact" ? "暂停接单中" : "本店暂时停止接单，请稍后再试";
  }
  return "";
}
