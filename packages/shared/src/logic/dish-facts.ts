/**
 * 菜品档案事实投影（防幻觉核心，前后端共用）。
 *
 * 档案是"可被 AI 安全消费的事实源"，不是"AI 生成物的存放地"。本模块是唯一出口：
 * 1. 只有 reviewStatus=PUBLISHED 才产出事实；草稿/待审一律返回 null，不允许当事实引用；
 * 2. 过敏原无明确结论 → 统一"未知"占位，绝不出现"不含/绝对安全"；
 * 3. 内部配方（食材用量、替换、来源）只对 STAFF 可见，顾客端拿不到；
 * 4. aiDraftText 永不进入事实视图；
 * 5. 视图不含价格、库存、营养数值——价格/库存查门店业务接口，营养无可靠来源即不产出。
 */
import {
  DISH_ALLERGEN_UNKNOWN_TEXT,
  DISH_ALLERGEN_STATE_LABELS,
  DISH_FOOD_SAFETY_STATUS_LABELS,
} from "../constants/dish.js";
import type {
  DishFactAllergen,
  DishFactsView,
  DishProfile,
} from "../schemas/dish.js";

/**
 * 把品牌层档案投影为"事实视图"。
 * @param profile 品牌层档案（可为空）
 * @param audience 受众：CONSUMER 不含内部配方；STAFF 含配方明细
 * @returns 已发布事实；档案缺失或未发布返回 null
 */
export function projectDishFacts(
  profile: DishProfile | null | undefined,
  audience: "CONSUMER" | "STAFF",
): DishFactsView | null {
  if (!profile || profile.reviewStatus !== "PUBLISHED") return null;

  // 过敏原：逐条保留明确结论；没有任何条目时给"未知"占位，绝不声称不含。
  const allergens: DishFactAllergen[] = profile.allergens.length
    ? profile.allergens.map((a) => ({
        name: a.name,
        state: a.state,
        label: a.state === "UNKNOWN" ? DISH_ALLERGEN_UNKNOWN_TEXT : DISH_ALLERGEN_STATE_LABELS[a.state],
      }))
    : [{ name: "过敏原", state: "UNKNOWN", label: DISH_ALLERGEN_UNKNOWN_TEXT }];

  // 内部配方仅 STAFF 可见；用量/来源缺失就是不产出，不用 0 或猜测填补。
  const ingredients =
    audience === "STAFF"
      ? profile.ingredients.map((i) => ({
          name: i.name,
          standardQty: i.standardQty ?? null,
          unit: i.unit ?? null,
          optional: i.optional,
          substitute: i.substitute ?? null,
        }))
      : [];

  return {
    goodsId: profile.goodsId,
    recipeVersion: profile.recipeVersion ?? null,
    allergens,
    foodSafetyStatus: profile.foodSafetyStatus,
    foodSafetyLabel:
      profile.foodSafetyStatus === "UNKNOWN"
        ? DISH_FOOD_SAFETY_STATUS_LABELS.UNKNOWN
        : DISH_FOOD_SAFETY_STATUS_LABELS[profile.foodSafetyStatus],
    tags: [...profile.tags],
    priceAndAvailabilitySource: "STORE_BUSINESS_API",
    ingredients,
  };
}

/**
 * 供推荐/问答前的安全校验：档案是否可作为事实消费。
 * AI 在引用前必须调用；未发布或无档案时不应据其作答。
 */
export function isDishFactsUsable(profile: DishProfile | null | undefined): boolean {
  return projectDishFacts(profile, "CONSUMER") !== null;
}
