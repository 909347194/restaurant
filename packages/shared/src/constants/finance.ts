/**
 * 期间费用与门店月度目标的口径常量（shared 单一事实源，前后端共用）。
 *
 * 口径（用户 2026-12-26 定调）：
 * - 期间费用**直接归属门店**（录入时选门店），不做跨店分摊；
 * - 不做菜品配方 BOM、不做会员体系，因此目标只考核「营收 / 食材率 / 人工率 / 净利」四项。
 */

/** 期间费用分类（顺序即界面展示顺序） */
export const EXPENSE_CATEGORIES = [
  "RENT",
  "UTILITIES",
  "DEPRECIATION",
  "PLATFORM_COMMISSION",
  "MARKETING",
  "OTHER",
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  RENT: "房租",
  UTILITIES: "水电燃气",
  DEPRECIATION: "折旧",
  PLATFORM_COMMISSION: "平台抽佣",
  MARKETING: "营销推广",
  OTHER: "其他",
};

/** 期间费用口径说明：成本页与费用页共用，避免文案与实现漂移。 */
export const EXPENSE_SCOPE_NOTE =
  "期间费用直接归属到门店（不做跨店分摊）：录入时选门店，填金额与费用归属日，按归属日落区间；" +
  "门店净利润 = 净销售额 − 食材成本 − 人员成本 − 期间费用（房租、水电燃气、折旧、平台抽佣、营销推广、其他）。";

/** 目标月份格式：YYYY-MM（北京自然月）。 */
export const TARGET_MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

/** 门店月度目标口径：按自然月考核，达成率 = 实际 ÷ 目标；成本率类目标「实际 ≤ 目标」为达标。 */
export const TARGET_SCOPE_NOTE =
  "目标按门店 × 自然月设定：净销售额目标与净利目标看达成率（实际 ÷ 目标），" +
  "食材率 / 人工率目标看是否超标（实际 ≤ 目标为达标，超出记「超标」）；未设目标的店不参与达成率排名。";