/**
 * 角色编码与「角色域」——角色元数据的唯一事实源。
 *
 * 7 个内置角色（门店 5 个 + 总部 2 个），每个角色只声明一次：
 * - `label`：中文名（管理端 / App 展示统一口径）
 * - `domain`：角色域。`STORE` = 门店职能线（必须归属具体门店或门店所在组织节点）；
 *   `HQ` = 总部职能线（跨店视角，不绑定任何单一门店）
 * - `inherits`：RBAC1 继承边（child 继承 parent 的全部权限；rbac.ts 由它派生 ROLE_INHERITS）
 * - `storeManagement`：是否属于「门店管理层」（看本店经营数据的口径）
 *
 * 扩展方式（唯一入口）：新增总部职能角色 = 在 ROLE_DEFINITIONS 加一行，
 * 然后重跑 RBAC 权限种子（`pnpm -F @restaurant/api run seed`）。
 * 角色域派生出的能力（跨店数据范围、App 总部视角、群聊跨店列表与发言、公告发布默认授权、
 * 员工建档的「总部/门店不得混配」校验）全部自动生效，不需要再逐个文件加角色码。
 *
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
  /** 财务：跨店只读查看报表与账务（总部职能线） */
  FINANCE: "FINANCE",
  /** 超级管理员：全局管理（总部职能线，可写） */
  SUPER_ADMIN: "SUPER_ADMIN",
} as const;

export type RoleCode = (typeof ROLE_CODES)[keyof typeof ROLE_CODES];

export const ALL_ROLE_CODES: readonly RoleCode[] = Object.values(ROLE_CODES);

/** 角色域：门店职能线 / 总部职能线 */
export const ROLE_DOMAINS = {
  STORE: "STORE",
  HQ: "HQ",
} as const;

export type RoleDomain = (typeof ROLE_DOMAINS)[keyof typeof ROLE_DOMAINS];

export interface RoleDefinition {
  readonly label: string;
  readonly domain: RoleDomain;
  /** 继承的父角色（child 继承 parent 的全部权限，RBAC1） */
  readonly inherits?: readonly RoleCode[];
  /** 门店管理层（看本店经营数据、订单、门店菜品的口径） */
  readonly storeManagement?: boolean;
}

export const ROLE_DEFINITIONS: Record<RoleCode, RoleDefinition> = {
  [ROLE_CODES.STAFF]: { label: "员工", domain: ROLE_DOMAINS.STORE },
  [ROLE_CODES.MANAGER]: {
    label: "经理",
    domain: ROLE_DOMAINS.STORE,
    inherits: [ROLE_CODES.STAFF],
    storeManagement: true,
  },
  [ROLE_CODES.HEAD_CHEF]: {
    label: "厨师长",
    domain: ROLE_DOMAINS.STORE,
    inherits: [ROLE_CODES.STAFF],
    storeManagement: true,
  },
  [ROLE_CODES.DEPUTY_HEAD_CHEF]: {
    label: "副厨师长",
    domain: ROLE_DOMAINS.STORE,
    inherits: [ROLE_CODES.HEAD_CHEF],
    storeManagement: true,
  },
  [ROLE_CODES.STORE_MANAGER]: {
    label: "店长",
    domain: ROLE_DOMAINS.STORE,
    // 多条边汇聚所有门店角色：等价于「门店角色权限并集 + 店长独有特权」
    inherits: [
      ROLE_CODES.STAFF,
      ROLE_CODES.MANAGER,
      ROLE_CODES.HEAD_CHEF,
      ROLE_CODES.DEPUTY_HEAD_CHEF,
    ],
    storeManagement: true,
  },
  [ROLE_CODES.FINANCE]: { label: "财务", domain: ROLE_DOMAINS.HQ },
  [ROLE_CODES.SUPER_ADMIN]: { label: "超级管理员", domain: ROLE_DOMAINS.HQ },
};

/** 总部职能线：全局管理 / 跨店事务，不绑定任何单一门店（由 ROLE_DEFINITIONS 派生） */
export const HQ_ROLE_CODES: readonly RoleCode[] = ALL_ROLE_CODES.filter(
  (role) => ROLE_DEFINITIONS[role].domain === ROLE_DOMAINS.HQ,
);

/** 门店职能线：必须归属具体门店（或门店所在组织节点）（由 ROLE_DEFINITIONS 派生） */
export const STORE_ROLE_CODES: readonly RoleCode[] = ALL_ROLE_CODES.filter(
  (role) => ROLE_DEFINITIONS[role].domain === ROLE_DOMAINS.STORE,
);

export function isHqRole(role: RoleCode | string): boolean {
  return ROLE_DEFINITIONS[role as RoleCode]?.domain === ROLE_DOMAINS.HQ;
}

export function isStoreRole(role: RoleCode | string): boolean {
  return ROLE_DEFINITIONS[role as RoleCode]?.domain === ROLE_DOMAINS.STORE;
}

/**
 * 门店管理层：看本店经营数据（销售报表/经营概览）、订单、门店菜品。
 * 与「总部职能域跨店」相对；普通员工 STAFF 不在内（由 ROLE_DEFINITIONS.storeManagement 派生）。
 */
export const STORE_MANAGEMENT_ROLES: readonly RoleCode[] = ALL_ROLE_CODES.filter(
  (role) => ROLE_DEFINITIONS[role].storeManagement === true,
);

/** 角色中文名（管理端展示统一口径，由 ROLE_DEFINITIONS.label 派生） */
export const ROLE_LABELS: Record<RoleCode, string> = Object.fromEntries(
  ALL_ROLE_CODES.map((role) => [role, ROLE_DEFINITIONS[role].label]),
) as Record<RoleCode, string>;
