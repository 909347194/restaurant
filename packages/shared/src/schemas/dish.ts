/**
 * 菜品详细档案出入参（前后端同一份规则）。
 *
 * 归属分层：
 * - 品牌层事实 dishProfile：全网一份，超管维护，审核发布后才可被 AI/顾客消费；
 * - 门店层经营 storeDishProfile：本店一份，店长维护；价格与上下架仍在 store_goods，
 *   本档案只放"出品口径 / 可售时段 / 套餐关系 / 做法差异"，不复制实时库存与售价。
 *   可选分量/规格统一由品牌层 goods_skus 承担（基准价 + 差价），本档案不设计价规格。
 */
import { z } from "zod";
import {
  DISH_ALLERGEN_STATES,
  DISH_FOOD_SAFETY_STATUSES,
  DISH_PROFILE_REVIEW_STATUSES,
  DISH_SOURCE_KINDS,
} from "../constants/dish.js";

const text = (max: number) => z.string().trim().max(max);
const nullableText = (max: number) => text(max).nullable().optional();
const qty = z.number().finite().min(0, "用量不能为负").max(999_999, "用量超出范围");

/** 食材明细（品牌层）：标准用量有来源才可核验；缺数据留空表示未知，不猜测。 */
export const dishIngredientSchema = z.object({
  name: text(64).min(1, "食材名不能为空"),
  standardQty: qty.nullable().optional(),
  unit: nullableText(16),
  optional: z.boolean().default(false),
  substitute: nullableText(64),
  sourceKind: z.enum(DISH_SOURCE_KINDS).default("UNKNOWN"),
  sourceRef: nullableText(200),
});
export type DishIngredient = z.infer<typeof dishIngredientSchema>;

/** 过敏原条目（品牌层）：结论只能是 含有/可能交叉接触/未知，不设"绝对不含"。 */
export const dishAllergenSchema = z.object({
  name: text(64).min(1, "过敏原名不能为空"),
  state: z.enum(DISH_ALLERGEN_STATES),
  sourceKind: z.enum(DISH_SOURCE_KINDS).default("UNKNOWN"),
  sourceRef: nullableText(200),
});
export type DishAllergen = z.infer<typeof dishAllergenSchema>;

/** 品牌层档案输出（结构化五组事实 + 审核/来源审计）。 */
export const dishProfileSchema = z.object({
  goodsId: z.string(),
  /** 别名：仅用于检索，不进事实文案 */
  aliases: z.array(text(32).min(1)).max(30).default([]),
  tags: z.array(text(32).min(1)).max(30).default([]),
  /** 食材组成 */
  ingredients: z.array(dishIngredientSchema).max(200).default([]),
  /** 配方版本：结构变更需升版本，便于追踪 */
  recipeVersion: nullableText(32),
  /** 食安与过敏原 */
  allergens: z.array(dishAllergenSchema).max(100).default([]),
  crossContactNote: nullableText(300),
  dietaryTags: z.array(text(32).min(1)).max(30).default([]),
  foodSafetyStatus: z.enum(DISH_FOOD_SAFETY_STATUSES).default("UNKNOWN"),
  /** AI 草拟文案：独立于事实，永不发布，消费侧必须忽略 */
  aiDraftText: nullableText(2000),
  /** 来源与审计 */
  sourceKind: z.enum(DISH_SOURCE_KINDS).default("UNKNOWN"),
  sourceRef: nullableText(200),
  maintainerId: z.string().nullable(),
  reviewerId: z.string().nullable(),
  reviewStatus: z.enum(DISH_PROFILE_REVIEW_STATUSES),
  version: z.number().int().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DishProfile = z.infer<typeof dishProfileSchema>;

/** 新建/更新品牌层档案：goodsId 走路径，审核字段由状态机接口控制。 */
export const upsertDishProfileSchema = z.object({
  aliases: z.array(text(32).min(1)).max(30).default([]),
  tags: z.array(text(32).min(1)).max(30).default([]),
  ingredients: z.array(dishIngredientSchema).max(200).default([]),
  recipeVersion: nullableText(32),
  allergens: z.array(dishAllergenSchema).max(100).default([]),
  crossContactNote: nullableText(300),
  dietaryTags: z.array(text(32).min(1)).max(30).default([]),
  foodSafetyStatus: z.enum(DISH_FOOD_SAFETY_STATUSES).default("UNKNOWN"),
  aiDraftText: nullableText(2000),
  sourceKind: z.enum(DISH_SOURCE_KINDS).default("UNKNOWN"),
  sourceRef: nullableText(200),
});
export type UpsertDishProfileInput = z.infer<typeof upsertDishProfileSchema>;

/** 审核动作：PENDING（提交待审）/ PUBLISHED（审核发布）/ DRAFT（打回草稿）。 */
export const reviewDishProfileSchema = z.object({
  status: z.enum(DISH_PROFILE_REVIEW_STATUSES),
  note: nullableText(200),
});
export type ReviewDishProfileInput = z.infer<typeof reviewDishProfileSchema>;

/** 可售时段（门店层）：按天的时间窗，简化为字符串，如 "11:00-14:00"。 */
export const dishSaleWindowSchema = z
  .object({
    days: z.array(z.number().int().min(0).max(6)).max(7).default([]),
    start: text(8).min(1),
    end: text(8).min(1),
  })
  .refine((v) => v.start < v.end, { message: "时段开始须早于结束" });
export type DishSaleWindow = z.infer<typeof dishSaleWindowSchema>;

/** 门店层经营信息输出（不复制售价与实时库存，不设计价规格）。 */
export const storeDishProfileSchema = z.object({
  storeId: z.string(),
  goodsId: z.string(),
  /** 本店出品口径说明（如「大份约 500g」）：仅展示，不参与计价；计价分量/规格在 goods_skus */
  portionNote: nullableText(64),
  saleWindows: z.array(dishSaleWindowSchema).max(20).default([]),
  /** 套餐关系：仅存本店关联菜品 ID，具体价格在业务接口 */
  comboGoodsIds: z.array(z.string()).max(50).default([]),
  /** 本店做法差异（仅授权员工可见，不进顾客菜单） */
  practiceNote: nullableText(500),
  maintainerId: z.string().nullable(),
  reviewerId: z.string().nullable(),
  version: z.number().int().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type StoreDishProfile = z.infer<typeof storeDishProfileSchema>;

export const upsertStoreDishProfileSchema = z.object({
  portionNote: nullableText(64),
  saleWindows: z.array(dishSaleWindowSchema).max(20).default([]),
  comboGoodsIds: z.array(z.string()).max(50).default([]),
  practiceNote: nullableText(500),
});
export type UpsertStoreDishProfileInput = z.infer<typeof upsertStoreDishProfileSchema>;

// ---------- 面向消费的事实视图（防幻觉出口） ----------

/** 单一过敏原在事实视图里的呈现。 */
export const dishFactAllergenSchema = z.object({
  name: z.string(),
  state: z.enum(DISH_ALLERGEN_STATES),
  label: z.string(),
});
export type DishFactAllergen = z.infer<typeof dishFactAllergenSchema>;

/**
 * 事实视图：AI / 顾客端唯一允许消费的档案出口。
 * - 只在 reviewStatus=PUBLISHED 时返回事实，否则返回 null（不得拿草稿/待审当事实）；
 * - 过敏原无明确结论时给"未知"占位，绝不出现"不含"；
 * - 内部配方（食材用量与来源）只在 audience=STAFF 时可见；
 * - aiDraftText 永不进入本视图；本视图不含营养、价格、库存字段。
 */
export const dishFactsViewSchema = z.object({
  goodsId: z.string(),
  recipeVersion: z.string().nullable(),
  allergens: z.array(dishFactAllergenSchema),
  foodSafetyStatus: z.enum(DISH_FOOD_SAFETY_STATUSES),
  foodSafetyLabel: z.string(),
  tags: z.array(z.string()),
  /** 价格与可售状态以门店业务接口为准——显式标记，避免静态档案冒充实时库存 */
  priceAndAvailabilitySource: z.literal("STORE_BUSINESS_API"),
  /** 内部配方明细：仅 STAFF */
  ingredients: z.array(
    z.object({
      name: z.string(),
      standardQty: z.number().nullable(),
      unit: z.string().nullable(),
      optional: z.boolean(),
      substitute: z.string().nullable(),
    }),
  ),
});
export type DishFactsView = z.infer<typeof dishFactsViewSchema>;
