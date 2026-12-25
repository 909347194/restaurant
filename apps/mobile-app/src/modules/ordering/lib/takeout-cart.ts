import {
  resolveTopCategoryId,
  topLevelCategories,
  type CategoryTreeNode,
  type CreateOrderInput,
  type GoodsSku,
  type Option,
  type OptionGroup,
  type Order,
  type StoreGoods,
} from "@restaurant/shared";

/**
 * 外带「快单」的纯计算：购物车合并/增减、单价估算、规格选项校验、下单载荷。
 *
 * 为什么外带走 App 原生而不是复用 H5（对「只有一套点单 UI」的一个例外，取舍见 devlog）：
 * H5 的顾客通道绑定在桌会话上（凭证带 sessionId、购物车挂在会话上、下单必须 tableSessionId），
 * 外带要复用就得新开一张外带购物车表 + 无会话游客令牌 + H5 `/takeout` 路由，改动面比堂食大。
 * 而外带在店里的真实场景是「服务员帮顾客在手机上快速开一张打包单」：
 * 菜品少、流程短、不需要桌台，用员工已有的 `POST /orders`（dineType=TAKEOUT）就能直接落后厨。
 *
 * 口径与后端 createOrderInTx 保持一致（单价 = 门店售价 + 规格差价 + 选项差价；只选 ENABLED）；
 * 最终金额永远以服务端快照为准，这里的 unitPrice 只用于收银前的即时预览。
 */

/** 外带车里的一行：同菜 + 同规格 + 同选项合并成一行（key 决定合并） */
export interface TakeoutLine {
  key: string;
  storeGoodsId: string;
  goodsName: string;
  /** 规格 + 选项的文字摘要（如「大份 · 微辣、加蛋」）；空串表示无规格 */
  specText: string;
  unitPrice: number;
  quantity: number;
  /** 单菜备注（选填，≤100 字）：与顾客端一致，落到 order_items.remark，后厨大屏按菜展示 */
  remark?: string;
  skuId?: string;
  optionIds?: string[];
}

export interface TakeoutCartSummary {
  count: number;
  total: number;
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** 单菜备注长度上限（与 createOrderSchema 的 item.remark ≤100 一致） */
export const TAKEOUT_ITEM_REMARK_MAX = 100;

/** 备注归一化：去首尾空白、截断到上限；空串视为无备注 */
export function normalizeItemRemark(value: string | null | undefined): string {
  return (value ?? "").trim().slice(0, TAKEOUT_ITEM_REMARK_MAX);
}

/** 组合键：同菜 + 同规格 + 同选项 + 同单菜备注 → 同一行（选项顺序无关；备注不同不能合并） */
export function takeoutLineKey(input: {
  storeGoodsId: string;
  skuId?: string | null;
  optionIds?: readonly string[] | null;
  remark?: string | null;
}): string {
  const options = [...(input.optionIds ?? [])].sort().join(",");
  const remark = normalizeItemRemark(input.remark);
  return `${input.storeGoodsId}|${input.skuId ?? ""}|${options}|${remark}`;
}

/** 可用规格：只取 ENABLED，按 sortOrder 排（停用规格后端不认） */
export function enabledSkus(skus: readonly GoodsSku[]): GoodsSku[] {
  return skus
    .filter((sku) => sku.status === "ENABLED")
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
}

/** 可用选项组：只取 ENABLED 组，组内只取 ENABLED 选项，按 sortOrder 排 */
export function enabledGroups(groups: readonly OptionGroup[]): OptionGroup[] {
  return groups
    .filter((group) => group.status === "ENABLED")
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((group) => ({
      ...group,
      options: (group.options ?? [])
        .filter((option) => option.status === "ENABLED")
        .sort((a, b) => a.sortOrder - b.sortOrder),
    }));
}

/** 这道菜是否需要先选规格/选项（有可用规格或可用选项组） */
export function hasCustomization(
  skus: readonly GoodsSku[],
  groups: readonly OptionGroup[],
): boolean {
  return skus.length > 0 || groups.some((group) => (group.options ?? []).length > 0);
}

/** 单价 = 门店售价 + 规格差价 + 所选选项差价（只累加确实存在于可用列表里的项） */
export function takeoutUnitPrice(
  basePrice: number,
  sku: GoodsSku | null | undefined,
  groups: readonly OptionGroup[],
  optionIds: readonly string[],
): number {
  const picked = new Set(optionIds);
  let adjust = sku ? sku.priceAdjust : 0;
  for (const group of groups) {
    for (const option of group.options ?? []) {
      if (picked.has(option.id)) adjust += option.priceAdjust;
    }
  }
  return roundMoney(basePrice + adjust);
}

/** 选项勾选校验：单选组最多 1 项、必选组至少 1 项；通过返回 null，否则返回提示文案 */
export function selectionError(
  groups: readonly OptionGroup[],
  optionIds: readonly string[],
): string | null {
  const picked = new Set(optionIds);
  for (const group of groups) {
    const count = (group.options ?? []).filter((option: Option) => picked.has(option.id)).length;
    if (group.selectMode === "SINGLE" && count > 1) return `「${group.name}」只能选一项`;
    if (group.required && count === 0) return `请选择「${group.name}」`;
  }
  return null;
}

/** 规格/选项摘要：「大份 · 微辣、加蛋」；都没有返回空串 */
export function specText(
  sku: GoodsSku | null | undefined,
  groups: readonly OptionGroup[],
  optionIds: readonly string[],
): string {
  const picked = new Set(optionIds);
  const optionNames: string[] = [];
  for (const group of groups) {
    for (const option of group.options ?? []) {
      if (picked.has(option.id)) optionNames.push(option.name);
    }
  }
  return [sku?.name, ...optionNames].filter(Boolean).join(" · ");
}

/** 加一行：同 key 合并数量，否则追加 */
export function addLine(lines: readonly TakeoutLine[], line: TakeoutLine): TakeoutLine[] {
  const existing = lines.find((item) => item.key === line.key);
  if (!existing) return [...lines, line];
  return lines.map((item) =>
    item.key === line.key ? { ...item, quantity: item.quantity + line.quantity } : item,
  );
}

/**
 * 改某一行的单菜备注：重算合并键后与同菜同规格同选项同备注的行合并（不产生重复行）。
 * 改回空串等价于去掉备注；返回顺序按原行首次出现顺序。
 */
export function setLineRemark(
  lines: readonly TakeoutLine[],
  key: string,
  remark: string | null | undefined,
): TakeoutLine[] {
  const nextRemark = normalizeItemRemark(remark);
  const merged: TakeoutLine[] = [];
  for (const line of lines) {
    const updated =
      line.key === key
        ? {
            ...line,
            remark: nextRemark || undefined,
            key: takeoutLineKey({
              storeGoodsId: line.storeGoodsId,
              skuId: line.skuId,
              optionIds: line.optionIds,
              remark: nextRemark,
            }),
          }
        : line;
    const existing = merged.find((item) => item.key === updated.key);
    if (existing) existing.quantity += updated.quantity;
    else merged.push({ ...updated });
  }
  return merged;
}

/** 改数量：数量减到 0 即删除该行 */
export function changeQuantity(
  lines: readonly TakeoutLine[],
  key: string,
  delta: number,
): TakeoutLine[] {
  return lines
    .map((item) => (item.key === key ? { ...item, quantity: item.quantity + delta } : item))
    .filter((item) => item.quantity > 0);
}

/** 合计：件数（数量之和）与金额 */
export function cartSummary(lines: readonly TakeoutLine[]): TakeoutCartSummary {
  let count = 0;
  let total = 0;
  for (const line of lines) {
    count += line.quantity;
    total += line.unitPrice * line.quantity;
  }
  return { count, total: roundMoney(total) };
}

/** 下单载荷：dineType=TAKEOUT、不带 tableSessionId（外带单没有桌台概念）；备注为空不传 */
export function buildTakeoutOrderInput(
  storeId: string,
  lines: readonly TakeoutLine[],
  remark?: string,
): CreateOrderInput {
  const trimmed = remark?.trim();
  return {
    storeId,
    dineType: "TAKEOUT",
    items: lines.map((line) => {
      const itemRemark = normalizeItemRemark(line.remark);
      return {
        storeGoodsId: line.storeGoodsId,
        quantity: line.quantity,
        ...(line.skuId ? { skuId: line.skuId } : {}),
        ...(line.optionIds && line.optionIds.length > 0 ? { optionIds: line.optionIds } : {}),
        ...(itemRemark ? { remark: itemRemark } : {}),
      };
    }),
    ...(trimmed ? { remark: trimmed } : {}),
  };
}

/** 外带单判定（待收款列表从全店 CREATED 订单里过滤） */
export function isTakeoutOrder(order: Pick<Order, "dineType">): boolean {
  return order.dineType === "TAKEOUT";
}

/** 菜单展示项：只取在售（ON_SALE）的固定价菜品；称重菜不在快单里做（要输入重量，交回收银台） */
export function takeoutMenuables(items: readonly StoreGoods[]): StoreGoods[] {
  return items.filter(
    (item) => item.status === "ON_SALE" && item.goods?.pricingType !== "WEIGHTED" && item.goods,
  );
}

export interface TakeoutMenuSection {
  /** 顶级分类 id；「未分类」兜底组为 "other" */
  id: string;
  title: string;
  items: StoreGoods[];
}

/**
 * 外带菜单按「顶级分类」分组：与顾客点餐端 `groupConsumerMenu`、desktop 点单端同一套口径
 * （共享 `resolveTopCategoryId` / `topLevelCategories`，祖孙三级都归到顶级祖先）。
 * - 顶级分类按 categories 的排序顺序出现，空组不展示；
 * - categoryId 为空或不在树中的菜品归入末尾「未分类」——不丢菜，也不造一个假分类。
 */
export function groupTakeoutMenu(
  menu: readonly StoreGoods[],
  categories: readonly CategoryTreeNode[],
): TakeoutMenuSection[] {
  const itemsByTop = new Map<string, StoreGoods[]>();
  for (const item of menu) {
    const key = resolveTopCategoryId(item.goods?.categoryId, categories) ?? "other";
    const bucket = itemsByTop.get(key);
    if (bucket) bucket.push(item);
    else itemsByTop.set(key, [item]);
  }
  const sections: TakeoutMenuSection[] = [];
  for (const category of topLevelCategories(categories)) {
    const items = itemsByTop.get(category.id);
    if (items?.length) sections.push({ id: category.id, title: category.name, items });
  }
  const other = itemsByTop.get("other");
  if (other?.length) sections.push({ id: "other", title: "未分类", items: other });
  return sections;
}
