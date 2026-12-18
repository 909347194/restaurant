/**
 * 组织与门店常量（组织树方案 C）：
 * - 组织单元 org_units 是一棵树：总部(HQ)为根 → 区域(REGION) → 门店(STORE)；
 * - 总部职能线（超管/财务）挂根节点，不占门店名额、不参与经营统计；
 * - 数据范围 = 以员工所属节点为根的子树；配置时递归展开闭包，请求时 O(1) 查表。
 */

/** 组织单元类型 */
export const ORG_UNIT_TYPES = ["HQ", "REGION", "STORE"] as const;
export type OrgUnitType = (typeof ORG_UNIT_TYPES)[number];

export const ORG_UNIT_LABELS: Record<OrgUnitType, string> = {
  HQ: "总部",
  REGION: "区域",
  STORE: "门店",
};

/** 组织单元状态：正常 / 停用（停用节点及其子树不参与经营） */
export const ORG_UNIT_STATUSES = ["ACTIVE", "DISABLED"] as const;
export type OrgUnitStatus = (typeof ORG_UNIT_STATUSES)[number];

/** 总部节点固定编码（全树唯一，种子创建，不可删除） */
export const HQ_UNIT_CODE = "HQ";

/** 门店菜品售卖状态 */
export const STORE_DISH_STATUSES = ["ON_SALE", "OFF_SALE", "SOLD_OUT"] as const;
export type StoreDishStatus = (typeof STORE_DISH_STATUSES)[number];

export const STORE_DISH_STATUS_LABELS: Record<StoreDishStatus, string> = {
  ON_SALE: "在售",
  OFF_SALE: "下架",
  SOLD_OUT: "售罄",
};

/** 菜品库状态（品牌层，总部维护） */
export const DISH_STATUSES = ["ENABLED", "DISABLED"] as const;
export type DishStatus = (typeof DISH_STATUSES)[number];

/** 价格精度：人民币两位小数 */
export const PRICE_SCALE = 2;
