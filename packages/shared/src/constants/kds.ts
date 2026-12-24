/**
 * 后厨大屏（KDS）展示配置常量：门店级一份，全店大屏共用。
 * 配置的是"怎么展示"（节奏、顺序、是否显示等待时长），不是"怎么干活"——
 * 上菜/划单仍在员工端操作，大屏始终只读。
 */

/** 轮换顺序：FIFO=先到先做（最早下单先展示）；TABLE=按桌号升序（外带/无桌排最后） */
export const KDS_ROTATE_ORDERS = ["FIFO", "TABLE"] as const;
export type KdsRotateOrder = (typeof KDS_ROTATE_ORDERS)[number];

export const KDS_ROTATE_ORDER_LABELS: Record<KdsRotateOrder, string> = {
  FIFO: "先到先做",
  TABLE: "按桌号",
};

export const KDS_ROTATE_ORDER_HINTS: Record<KdsRotateOrder, string> = {
  FIFO: "下单最早的一桌先展示，后厨先处理压得最久的单",
  TABLE: "按 A01、A02… 桌号顺序走，外带排在最后",
};

/** 每桌停留秒数：允许配置的上下限与默认值（大屏永不显示秒数/倒计时） */
export const KDS_ROTATE_SECONDS_MIN = 2;
export const KDS_ROTATE_SECONDS_MAX = 30;
export const DEFAULT_KDS_ROTATE_SECONDS = 5;
export const KDS_ROTATE_SECONDS_PRESETS = [3, 5, 8, 10] as const;
