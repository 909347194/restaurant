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

/** 总部职能线：全局管理/跨店事务，不绑定任何单一门店 */
export const HQ_ROLE_CODES: readonly RoleCode[] = [ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN];

/** 门店职能线：必须归属具体门店（或门店所在组织节点） */
export const STORE_ROLE_CODES: readonly RoleCode[] = [
  ROLE_CODES.STAFF,
  ROLE_CODES.MANAGER,
  ROLE_CODES.HEAD_CHEF,
  ROLE_CODES.DEPUTY_HEAD_CHEF,
  ROLE_CODES.STORE_MANAGER,
];

export function isHqRole(role: RoleCode | string): boolean {
  return (HQ_ROLE_CODES as readonly string[]).includes(role);
}

export function isStoreRole(role: RoleCode | string): boolean {
  return (STORE_ROLE_CODES as readonly string[]).includes(role);
}

/**
 * 门店管理层：看本店经营数据（销售报表/经营概览）、订单、门店菜品。
 * 与「总部职能（超管/财务）跨店」相对；普通员工 STAFF 不在内。
 * 前后端共用，避免报表 / 概览 / 菜单的可见角色口径漂移。
 */
export const STORE_MANAGEMENT_ROLES: readonly RoleCode[] = [
  ROLE_CODES.STORE_MANAGER,
  ROLE_CODES.MANAGER,
  ROLE_CODES.HEAD_CHEF,
  ROLE_CODES.DEPUTY_HEAD_CHEF,
];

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
