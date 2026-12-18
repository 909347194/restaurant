/**
 * 角色编码（与《组织与权限设计》7 个角色一一对应：门店 5 个 + 总部 2 个）。
 * 权限码（如 order:read）不在此处硬编码，由后端权限表下发，前端只消费。
 */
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

export const ALL_ROLE_CODES: readonly RoleCode[] = Object.values(ROLE_CODES);

/** 角色中文名（管理端展示统一口径） */
export const ROLE_LABELS: Record<RoleCode, string> = {
  STAFF: "员工",
  MANAGER: "经理",
  HEAD_CHEF: "厨师长",
  DEPUTY_HEAD_CHEF: "副厨师长",
  STORE_MANAGER: "店长",
  FINANCE: "财务",
  SUPER_ADMIN: "超级管理员",
};
