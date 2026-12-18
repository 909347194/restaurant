/** 全局常量（与《业务场景与领域设计》口径一致，改口径只改这里） */

/** 订单项状态机（订单项级：一道菜一个状态） */
export const ORDER_ITEM_STATES = [
  "PLACED", // 已下单
  "ACCEPTED", // 已接单
  "COOKING", // 制作中
  "READY", // 已出餐
  "SERVED", // 已上桌
] as const;
export type OrderItemState = (typeof ORDER_ITEM_STATES)[number];

/** 制作中超时高亮阈值（一期统一 30 分钟，详细设计可配置化） */
export const COOKING_TIMEOUT_MINUTES = 30;

/** API 路径前缀大版本号（原生 APP 发版慢，版本兼容从 v1 立规矩） */
export const API_VERSION = "v1";
