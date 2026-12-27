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

/** 供应商状态：停用后不再出现在采购选单，历史单据与应付保留。 */
export const SUPPLIER_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export type SupplierStatus = (typeof SUPPLIER_STATUSES)[number];

export const SUPPLIER_STATUS_LABELS: Record<SupplierStatus, string> = {
  ACTIVE: "合作中",
  INACTIVE: "已停用",
};

/**
 * 应付账款状态：由「已付合计 vs 应付金额」推导，不手工置位。
 * UNPAID 未付 / PARTIAL 部分付款 / PAID 已付清。
 */
export const PAYABLE_STATUSES = ["UNPAID", "PARTIAL", "PAID"] as const;
export type PayableStatus = (typeof PAYABLE_STATUSES)[number];

export const PAYABLE_STATUS_LABELS: Record<PayableStatus, string> = {
  UNPAID: "未付款",
  PARTIAL: "部分付款",
  PAID: "已付清",
};

/** 付款方式（登记付款用，只记账不对接支付通道）。 */
export const PAYABLE_PAYMENT_METHODS = ["BANK", "CASH", "WECHAT", "ALIPAY", "OTHER"] as const;
export type PayablePaymentMethod = (typeof PAYABLE_PAYMENT_METHODS)[number];

export const PAYABLE_PAYMENT_METHOD_LABELS: Record<PayablePaymentMethod, string> = {
  BANK: "银行转账",
  CASH: "现金",
  WECHAT: "微信",
  ALIPAY: "支付宝",
  OTHER: "其他",
};

/**
 * 应付口径：一张采购单审核入库 → 一条应付（金额=采购单合计，付给该单供应商），
 * 付款可多次登记，余额 = 应付 − 已付合计；状态由余额推导（0 → PAID）。
 * 应付只反映「欠供应商多少 / 本期付了多少现金」，不重复进损益——食材成本在审核入库时已按入库额计过。
 */
export const PAYABLE_SCOPE_NOTE =
  "应付按「采购单审核入库」自动生成：金额 = 采购单合计，归属入库日与门店，供应商取采购单上的供应商；" +
  "付款支持分次登记，状态（未付 / 部分付款 / 已付清）由已付合计推导。" +
  "应付不重复进损益：食材成本已在审核入库时计入，应付只用于看「还欠供应商多少、本期付了多少现金」。";

/** 目标月份格式：YYYY-MM（北京自然月）。 */
export const TARGET_MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

/** 门店月度目标口径：按自然月考核，达成率 = 实际 ÷ 目标；成本率类目标「实际 ≤ 目标」为达标。 */
export const TARGET_SCOPE_NOTE =
  "目标按门店 × 自然月设定：净销售额目标与净利目标看达成率（实际 ÷ 目标），" +
  "食材率 / 人工率目标看是否超标（实际 ≤ 目标为达标，超出记「超标」）；未设目标的店不参与达成率排名。";