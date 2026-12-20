/**
 * 组织与商品常量：
 * - 组织单元 org_units 是一棵树：总部(HQ)为根 → 业态(CONCEPT) / 区域(REGION) → 门店(STORE)；
 *   CONCEPT 表示经营业态（烤肉 / 火锅 / 快餐…），多业态连锁下同一品牌的不同业态共用总部口径，
 *   但菜单/价格/出单等经营配置按业态分家；业态是可选的中间层，也可直接 HQ → STORE。
 * - 总部职能线（超管/财务）挂根节点，不占门店名额、不参与经营统计；
 * - 数据范围 = 以员工挂点为根的子树；配置时递归展开闭包，请求时 O(1) 查表。
 *   员工挂门店(STORE) → 单店；挂业态/区域节点 → 该子树内多店；挂总部 → 全店（仅超管/财务）。
 * - 商品范围：菜 / 酒水 / 包装零售，统一叫商品(goods)；菜品只是分类树里的一个节点。
 */

/** 组织单元类型（CONCEPT=经营业态，多业态连锁的分支层） */
export const ORG_UNIT_TYPES = ["HQ", "CONCEPT", "REGION", "STORE"] as const;
export type OrgUnitType = (typeof ORG_UNIT_TYPES)[number];

export const ORG_UNIT_LABELS: Record<OrgUnitType, string> = {
  HQ: "总部",
  CONCEPT: "业态",
  REGION: "区域",
  STORE: "门店",
};

/** 组织单元状态：正常 / 停用（停用节点及其子树不参与经营） */
export const ORG_UNIT_STATUSES = ["ACTIVE", "DISABLED"] as const;
export type OrgUnitStatus = (typeof ORG_UNIT_STATUSES)[number];

/** 总部节点固定编码（全树唯一，种子创建，不可删除） */
export const HQ_UNIT_CODE = "HQ";

/** 门店商品售卖状态 */
export const STORE_GOODS_STATUSES = ["ON_SALE", "OFF_SALE", "SOLD_OUT"] as const;
export type StoreGoodsStatus = (typeof STORE_GOODS_STATUSES)[number];

export const STORE_GOODS_STATUS_LABELS: Record<StoreGoodsStatus, string> = {
  ON_SALE: "在售",
  OFF_SALE: "下架",
  SOLD_OUT: "售罄",
};

/** 商品库状态（品牌层，总部维护） */
export const GOODS_STATUSES = ["ENABLED", "DISABLED"] as const;
export type GoodsStatus = (typeof GOODS_STATUSES)[number];

/** 计价类型：FIXED=按份/件固定价；WEIGHTED=按重量单价×重量 */
export const GOODS_PRICING_TYPES = ["FIXED", "WEIGHTED"] as const;
export type GoodsPricingType = (typeof GOODS_PRICING_TYPES)[number];

export const GOODS_PRICING_TYPE_LABELS: Record<GoodsPricingType, string> = {
  FIXED: "按份计价",
  WEIGHTED: "称重计价",
};

/** 常用计量单位（一期开放这些；称重时常选 斤/kg） */
export const GOODS_UNITS = ["份", "个", "斤", "kg", "瓶", "杯"] as const;
export type GoodsUnit = (typeof GOODS_UNITS)[number];

/** 商品分发策略：ALL=全网可见（默认），PARTIAL=仅按 goods_scope 授权可见 */
export const GOODS_DISTRIBUTION_SCOPES = ["ALL", "PARTIAL"] as const;
export type GoodsDistributionScope = (typeof GOODS_DISTRIBUTION_SCOPES)[number];

export const GOODS_DISTRIBUTION_SCOPE_LABELS: Record<GoodsDistributionScope, string> = {
  ALL: "全网可售",
  PARTIAL: "指定范围",
};

/** 价格精度：人民币两位小数 */
export const PRICE_SCALE = 2;
