/**
 * 菜品详细档案常量（《业务场景与领域设计》5.6，《AI Agent 设计》13）。
 *
 * 三层口径，务必区分：
 * - 品牌层事实（全网，超管维护）：名称/图片/别名/分类/标签、食材组成与配方版本、
 *   食安与过敏原、来源审计；须经审核发布后才能被 AI / 顾客当作事实消费。
 * - 门店层经营信息（本店，店长维护）：售价、规格/份量、可售时段、上下架/沽清售罄、
 *   本店做法差异；价格与可售状态一律以当前门店业务接口为准，静态档案不冒充实时库存。
 * - AI 草拟文案：单独字段，永不作为结构化事实入库/发布。
 *
 * 防幻觉底线：过敏原缺失标「未知」，不设「绝对不含」；营养等数值无可靠来源即留空；
 * 内部配方与操作细节只对授权员工可见。
 */

/** 档案审核状态：草稿 → 待审核 → 已发布。只有 PUBLISHED 才作为事实对外。 */
export const DISH_PROFILE_REVIEW_STATUSES = ["DRAFT", "PENDING", "PUBLISHED"] as const;
export type DishProfileReviewStatus = (typeof DISH_PROFILE_REVIEW_STATUSES)[number];

export const DISH_PROFILE_REVIEW_STATUS_LABELS: Record<DishProfileReviewStatus, string> = {
  DRAFT: "草稿",
  PENDING: "待审核",
  PUBLISHED: "已发布",
};

/** 过敏原结论：不设"绝对不含"，缺失一律 UNKNOWN。 */
export const DISH_ALLERGEN_STATES = ["PRESENT", "MAY_CONTAIN", "UNKNOWN"] as const;
export type DishAllergenState = (typeof DISH_ALLERGEN_STATES)[number];

export const DISH_ALLERGEN_STATE_LABELS: Record<DishAllergenState, string> = {
  PRESENT: "含有",
  MAY_CONTAIN: "可能交叉接触",
  UNKNOWN: "未知",
};

/** 食安审核状态：缺数据明确标 UNKNOWN，不声称绝对安全。 */
export const DISH_FOOD_SAFETY_STATUSES = ["UNKNOWN", "PENDING", "REVIEWED"] as const;
export type DishFoodSafetyStatus = (typeof DISH_FOOD_SAFETY_STATUSES)[number];

export const DISH_FOOD_SAFETY_STATUS_LABELS: Record<DishFoodSafetyStatus, string> = {
  UNKNOWN: "未知（待人工确认）",
  PENDING: "待审核",
  REVIEWED: "已审核",
};

/** 资料来源类型：只有可核验来源才允许标注为非 UNKNOWN。 */
export const DISH_SOURCE_KINDS = ["MANUAL", "SUPPLIER", "LAB_REPORT", "UNKNOWN"] as const;
export type DishSourceKind = (typeof DISH_SOURCE_KINDS)[number];

export const DISH_SOURCE_KIND_LABELS: Record<DishSourceKind, string> = {
  MANUAL: "总部人工录入",
  SUPPLIER: "供应商资料",
  LAB_REPORT: "检验报告",
  UNKNOWN: "来源未知",
};

/** 事实受众：顾客端 / 授权员工；内部配方与来源审计只对 STAFF 可见。 */
export const DISH_FACT_AUDIENCES = ["CONSUMER", "STAFF"] as const;
export type DishFactAudience = (typeof DISH_FACT_AUDIENCES)[number];

/** 过敏原结论缺失时对外固定文案——只说未知并引导人工确认，绝不出现"不含"字样。 */
export const DISH_ALLERGEN_UNKNOWN_TEXT = "未知（尚未核验，请向门店工作人员确认）";
