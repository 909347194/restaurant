/**
 * 交班（轻量交班记录，D7）：渠道汇总与长短款口径前后端共用。
 * 长短款 = 实收现金 - 备用金 - 应收现金；严禁以长补短，长短款如实展示。
 */

/** 交班渠道汇总分类：顾客自助单列一类（D5，不冒领收银员） */
export const CASH_SHIFT_CHANNELS = [
  "CASH",
  "WECHAT",
  "ALIPAY",
  "CARD",
  "OTHER",
  "SELF_SERVICE",
] as const;
export type CashShiftChannel = (typeof CASH_SHIFT_CHANNELS)[number];

export const CASH_SHIFT_CHANNEL_LABELS: Record<CashShiftChannel, string> = {
  CASH: "现金",
  WECHAT: "微信",
  ALIPAY: "支付宝",
  CARD: "银行卡",
  OTHER: "其他",
  SELF_SERVICE: "顾客自助",
};

/** 交班单默认时间窗：上一份交班止 → 当前时刻；首班从当日 00:00 起 */
export const CASH_SHIFT_DEFAULT_REMARK_MAX = 200;
