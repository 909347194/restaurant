/** 商品二期常量：规格状态 / 选项组选择模式 / 选项状态。 */

export const GOODS_SKU_STATUSES = ["ENABLED", "DISABLED"] as const;
export type GoodsSkuStatus = (typeof GOODS_SKU_STATUSES)[number];

export const OPTION_GROUP_SELECT_MODES = ["SINGLE", "MULTIPLE"] as const;
export type OptionGroupSelectMode = (typeof OPTION_GROUP_SELECT_MODES)[number];

export const OPTION_GROUP_STATUSES = ["ENABLED", "DISABLED"] as const;
export type OptionGroupStatus = (typeof OPTION_GROUP_STATUSES)[number];

export const OPTION_STATUSES = ["ENABLED", "DISABLED"] as const;
export type OptionStatus = (typeof OPTION_STATUSES)[number];

export const GOODS_SKU_STATUS_LABELS: Record<GoodsSkuStatus, string> = {
  ENABLED: "启用",
  DISABLED: "停用",
};

export const SELECT_MODE_LABELS: Record<OptionGroupSelectMode, string> = {
  SINGLE: "单选",
  MULTIPLE: "多选",
};
