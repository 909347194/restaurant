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

/** 角色编码（与《组织与权限设计》7 个角色一一对应：门店 5 个 + 总部 2 个） */
export const ROLE_CODES = {
  /** 员工：最底层基础角色 */
  STAFF: "STAFF",
  /** 经理：员工 + 前厅管理 */
  MANAGER: "MANAGER",
  /** 厨师长：员工 + 后厨管理 */
  HEAD_CHEF: "HEAD_CHEF",
  /** 副厨师长：继承厨师长 */
  DEPUTY_HEAD_CHEF: "DEPUTY_HEAD_CHEF",
  /** 店长：本店全权汇聚节点 */
  STORE_MANAGER: "STORE_MANAGER",
  /** 财务：跨店只读查看报表与账务 */
  FINANCE: "FINANCE",
  /** 超级管理员：全局管理 */
  SUPER_ADMIN: "SUPER_ADMIN",
} as const;
export type RoleCode = (typeof ROLE_CODES)[keyof typeof ROLE_CODES];
export const ALL_ROLE_CODES = Object.values(ROLE_CODES) as RoleCode[];
