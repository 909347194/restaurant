/**
 * 点单购物车纯逻辑（可单测）：
 * - 购物车行 = 门店商品 + 规格 + 选项组合；同组合自动合并数量；
 * - 预览金额仅用于收银员即时核对，最终金额以后端按门店售价计算为准。
 */
import type { CreateOrderItemInput, GoodsPricingType, StoreGoods } from "@restaurant/shared";
import { roundMoney } from "@/shared/utils/money";

export interface CartLine {
  key: string;
  storeGoodsId: string;
  goodsName: string;
  unit: string;
  pricingType: GoodsPricingType;
  /** 门店售价（含规格/选项差价前的基准价） */
  basePrice: number;
  skuId: string | null;
  skuName: string | null;
  optionIds: string[];
  optionNames: string[];
  /** 规格 + 选项差价合计（每单位） */
  priceAdjust: number;
  qty: number;
  weight: number;
  remark: string;
}

export function buildCartKey(
  storeGoodsId: string,
  skuId: string | null,
  optionIds: readonly string[],
): string {
  return `${storeGoodsId}|${skuId ?? ""}|${[...optionIds].sort().join(",")}`;
}

export function createCartLine(input: {
  storeGoods: StoreGoods;
  skuId?: string | null;
  skuName?: string | null;
  optionIds?: string[];
  optionNames?: string[];
  priceAdjust?: number;
  qty?: number;
  weight?: number;
}): CartLine {
  const { storeGoods } = input;
  const optionIds = input.optionIds ?? [];
  const skuId = input.skuId ?? null;
  const pricingType: GoodsPricingType = storeGoods.goods?.pricingType ?? "FIXED";
  return {
    key: buildCartKey(storeGoods.id, skuId, optionIds),
    storeGoodsId: storeGoods.id,
    goodsName: storeGoods.goods?.name ?? "未知商品",
    unit: storeGoods.goods?.unit ?? "份",
    pricingType,
    basePrice: storeGoods.price,
    skuId,
    skuName: input.skuName ?? null,
    optionIds,
    optionNames: input.optionNames ?? [],
    priceAdjust: input.priceAdjust ?? 0,
    qty: input.qty ?? 1,
    weight: input.weight ?? 0,
    remark: "",
  };
}

/** 每单位单价 = 门店售价 + 规格/选项差价 */
export function lineUnitPrice(line: CartLine): number {
  return roundMoney(line.basePrice + line.priceAdjust);
}

/** 行金额：按份 = 单价 × 数量；称重 = 单价 × 重量 */
export function lineAmount(line: CartLine): number {
  const unitPrice = lineUnitPrice(line);
  const amount = line.pricingType === "WEIGHTED" ? unitPrice * line.weight : unitPrice * line.qty;
  return roundMoney(Number.isFinite(amount) ? amount : 0);
}

export function cartTotal(lines: readonly CartLine[]): number {
  return roundMoney(lines.reduce((sum, line) => sum + lineAmount(line), 0));
}

export function cartCount(lines: readonly CartLine[]): number {
  return lines.reduce((sum, line) => sum + (line.pricingType === "WEIGHTED" ? 1 : line.qty), 0);
}

/** 转下单入参：金额不传（服务端算）；称重传 weight，按份传 quantity */
export function toCreateOrderItems(lines: readonly CartLine[]): CreateOrderItemInput[] {
  return lines
    .filter((line) => (line.pricingType === "WEIGHTED" ? line.weight > 0 : line.qty > 0))
    .map((line) => ({
      storeGoodsId: line.storeGoodsId,
      ...(line.pricingType === "WEIGHTED" ? { weight: line.weight } : { quantity: line.qty }),
      ...(line.skuId ? { skuId: line.skuId } : {}),
      ...(line.optionIds.length > 0 ? { optionIds: line.optionIds } : {}),
      ...(line.remark.trim() ? { remark: line.remark.trim() } : {}),
    }));
}
