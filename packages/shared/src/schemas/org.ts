import { z } from "zod";
import {
  GOODS_DISTRIBUTION_SCOPES,
  GOODS_PRICING_TYPES,
  GOODS_STATUSES,
  GOODS_UNITS,
  ORG_UNIT_STATUSES,
  ORG_UNIT_TYPES,
  STORE_GOODS_STATUSES,
} from "../constants/org.js";
import { KITCHEN_PRINT_TIMINGS } from "../constants/print.js";
import {
  KDS_ROTATE_ORDERS,
  KDS_ROTATE_SECONDS_MAX,
  KDS_ROTATE_SECONDS_MIN,
} from "../constants/kds.js";
import { pageQuerySchema } from "./api.js";

/** 组织单元 ID（UUID） */
export const orgUnitIdSchema = z.string().uuid("组织单元 ID 须为 UUID");

/** 组织单元（树节点） */
export const orgUnitSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  type: z.enum(ORG_UNIT_TYPES),
  parentId: z.string().nullable(),
  status: z.enum(ORG_UNIT_STATUSES),
  sortOrder: z.number().int(),
  createdAt: z.string(),
});
export type OrgUnit = z.infer<typeof orgUnitSchema>;

/** 组织单元 + 子孙 ID 列表（配置时递归闭包，请求时 O(1) 取用） */
export const orgSubtreeSchema = z.object({
  unit: orgUnitSchema,
  descendantIds: z.array(z.string()),
});
export type OrgSubtree = z.infer<typeof orgSubtreeSchema>;

/** 新建组织单元：总部(HQ)只能有一个且由种子创建，不允许经此接口再建 HQ */
export const createOrgUnitSchema = z.object({
  name: z.string().trim().min(1, "请输入名称").max(64, "名称最多 64 字"),
  code: z
    .string()
    .trim()
    .min(1, "请输入编码")
    .max(32, "编码最多 32 字")
    .regex(/^[A-Z0-9_-]+$/, "编码仅允许大写字母、数字、下划线、连字符"),
  type: z.enum(ORG_UNIT_TYPES).refine((t) => t !== "HQ", "总部节点不可新建，系统中仅有一个"),
  parentId: orgUnitIdSchema,
  sortOrder: z.number().int().min(0).default(0),
});
export type CreateOrgUnitInput = z.infer<typeof createOrgUnitSchema>;

/** 修改组织单元名称/排序（类型与父节点不变，避免闭包结构被就地改写） */
export const updateOrgUnitSchema = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    sortOrder: z.number().int().min(0).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "至少修改一项" });
export type UpdateOrgUnitInput = z.infer<typeof updateOrgUnitSchema>;

/** 门店对外联系电话：允许固话（区号-号码）或手机号，空值表示不展示 */
export const storePhoneSchema = z
  .string()
  .trim()
  .max(20, "联系电话最多 20 字符")
  .regex(/^[0-9+\-() ]{6,20}$/, "联系电话格式不正确（支持手机号或 0xx-xxxxxxx 固话）");

/** 门店纬度：-90 ~ 90（6 位小数 ≈ 0.1 米精度，足够围栏判定） */
export const storeLatitudeSchema = z
  .number()
  .min(-90, "纬度须在 -90 ~ 90 之间")
  .max(90, "纬度须在 -90 ~ 90 之间");
/** 门店经度：-180 ~ 180 */
export const storeLongitudeSchema = z
  .number()
  .min(-180, "经度须在 -180 ~ 180 之间")
  .max(180, "经度须在 -180 ~ 180 之间");

/** 门店（挂在 STORE 类型组织单元上的经营实体） */
export const storeSchema = z.object({
  id: z.string(),
  orgUnitId: z.string(),
  name: z.string(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  businessHours: z.string().nullable(),
  /**
   * 门店坐标（考勤围栏用）：未配置为 null。
   * 之所以挂在门店而不是员工：围栏是「这家店在哪」的事实，全店共用一份。
   */
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  /** 门店级出单时机：后厨单在落单时出（ON_ORDER）还是收款后出（ON_PAY） */
  kitchenPrintTiming: z.enum(KITCHEN_PRINT_TIMINGS),
  /** 后厨大屏展示配置（门店级，全店大屏共用）：自动轮换 / 每桌秒数 / 轮换顺序 / 等待时长提示 */
  kdsAutoRotate: z.boolean(),
  kdsRotateSeconds: z.number().int(),
  kdsRotateOrder: z.enum(KDS_ROTATE_ORDERS),
  kdsShowWaitTime: z.boolean(),
  status: z.enum(ORG_UNIT_STATUSES),
  createdAt: z.string(),
});
export type Store = z.infer<typeof storeSchema>;

/** 新建门店：关联一个 STORE 类型组织单元，一一对应 */
const orgUnitCodeInputSchema = z
  .string()
  .trim()
  .min(1, "请输入编码")
  .max(32, "编码最多 32 字")
  .regex(/^[A-Z0-9_-]+$/, "编码仅允许大写字母、数字、下划线、连字符");

/**
 * 新建门店：
 * - 复用已有 STORE 组织单元：传 orgUnitId；
 * - 一站式新建：传 name + code + parentId，后端在同一事务内创建门店组织单元、闭包与门店实体。
 */
export const createStoreSchema = z
  .object({
    orgUnitId: orgUnitIdSchema.optional(),
    name: z.string().trim().min(1, "请输入门店名称").max(64, "门店名称最多 64 字").optional(),
    code: orgUnitCodeInputSchema.optional(),
    parentId: orgUnitIdSchema.optional(),
    address: z.string().trim().max(200).nullable().optional(),
    phone: storePhoneSchema.nullable().optional(),
    businessHours: z.string().trim().max(100).nullable().optional(),
    kitchenPrintTiming: z.enum(KITCHEN_PRINT_TIMINGS).optional(),
    /** 后厨大屏展示配置（可选，缺省用默认值） */
    kdsAutoRotate: z.boolean().optional(),
    kdsRotateSeconds: z
      .number()
      .int()
      .min(KDS_ROTATE_SECONDS_MIN)
      .max(KDS_ROTATE_SECONDS_MAX)
      .optional(),
    kdsRotateOrder: z.enum(KDS_ROTATE_ORDERS).optional(),
    kdsShowWaitTime: z.boolean().optional(),
    /** 门店坐标（WGS84/GCJ02 由采集端决定）：考勤围栏 100m 判定基准；不填则不做距离校验 */
    latitude: storeLatitudeSchema.nullable().optional(),
    longitude: storeLongitudeSchema.nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.orgUnitId) return;
    if (!v.name) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["name"], message: "请输入门店名称" });
    if (!v.code) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["code"], message: "请输入门店编码" });
    if (!v.parentId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["parentId"], message: "请选择上级组织" });
    }
  });
export type CreateStoreInput = z.infer<typeof createStoreSchema>;

export const updateStoreSchema = z
  .object({
    /** 门店名称：与所属 STORE 组织单元名称同步修改 */
    name: z.string().trim().min(1, "请输入门店名称").max(64, "门店名称最多 64 字").optional(),
    address: z.string().trim().max(200).nullable().optional(),
    phone: storePhoneSchema.nullable().optional(),
    businessHours: z.string().trim().max(100).nullable().optional(),
    /** 门店坐标（WGS84/GCJ02 由采集端决定）：考勤围栏 100m 判定基准；不填则不做距离校验 */
    latitude: storeLatitudeSchema.nullable().optional(),
    longitude: storeLongitudeSchema.nullable().optional(),
    /** 出单时机（门店级开关）：店长/经理或超管可改，见 store.service 字段级权限 */
    kitchenPrintTiming: z.enum(KITCHEN_PRINT_TIMINGS).optional(),
    /** 后厨大屏展示配置：店长/经理或超管可改，保存后同店所有大屏即时生效 */
    kdsAutoRotate: z.boolean().optional(),
    kdsRotateSeconds: z
      .number()
      .int("轮换间隔须为整数秒")
      .min(KDS_ROTATE_SECONDS_MIN, `轮换间隔最短 ${KDS_ROTATE_SECONDS_MIN} 秒`)
      .max(KDS_ROTATE_SECONDS_MAX, `轮换间隔最长 ${KDS_ROTATE_SECONDS_MAX} 秒`)
      .optional(),
    kdsRotateOrder: z.enum(KDS_ROTATE_ORDERS).optional(),
    kdsShowWaitTime: z.boolean().optional(),
    status: z.enum(ORG_UNIT_STATUSES).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "至少修改一项" });
export type UpdateStoreInput = z.infer<typeof updateStoreSchema>;

// ---------- 商品分类树 ----------

/** 商品分类（多级树节点） */
export const categorySchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
  sortOrder: z.number().int(),
  status: z.enum(ORG_UNIT_STATUSES),
  createdAt: z.string(),
});
export type Category = z.infer<typeof categorySchema>;

/** 新建分类（超管）：code 一级内唯一，parentId 为空表示一级分类 */
export const createCategorySchema = z.object({
  name: z.string().trim().min(1, "请输入分类名").max(64, "分类名最多 64 字"),
  code: z
    .string()
    .trim()
    .min(1, "请输入编码")
    .max(32, "编码最多 32 字")
    .regex(/^[A-Z0-9_-]+$/, "编码仅允许大写字母、数字、下划线、连字符"),
  parentId: z.string().uuid("父分类 ID 须为 UUID").nullable().optional(),
  sortOrder: z.number().int().min(0).default(0),
});
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;

/** 修改分类：名称/排序/状态；父子关系不变（避免树结构就地改写） */
export const updateCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    sortOrder: z.number().int().min(0).optional(),
    status: z.enum(ORG_UNIT_STATUSES).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "至少修改一项" });
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;

// ---------- 品牌商品库 ----------

/** 品牌商品（总部维护：菜 / 酒水 / 包装零售） */
export const goodsSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  /** 所属分类（categories 树节点）；分类唯一真相，旧 category 文本列已移除 */
  categoryId: z.string().nullable(),
  description: z.string().nullable(),
  imageUrl: z.string().nullable(),
  /** 计价类型：按份固定价 / 称重单价×重量 */
  pricingType: z.enum(GOODS_PRICING_TYPES),
  /** 计量单位：份/个/斤/kg/瓶/杯 */
  unit: z.enum(GOODS_UNITS),
  /** 指导价（总部定）；称重商品为单位重量单价 */
  guidePrice: z.number(),
  /** 允许门店改价的下限 */
  minPrice: z.number(),
  /** 允许门店改价的上限 */
  maxPrice: z.number(),
  /** 分发策略：ALL=全网可见，PARTIAL=仅授权范围可见 */
  distributionScope: z.enum(GOODS_DISTRIBUTION_SCOPES),
  status: z.enum(GOODS_STATUSES),
  createdAt: z.string(),
});
export type Goods = z.infer<typeof goodsSchema>;

/** 金额：非负、两位小数 */
const moneySchema = z
  .number()
  .finite()
  .min(0, "价格不能为负")
  .max(999_999.99, "价格超出范围")
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "价格最多两位小数");

/** 新建商品（仅总部/超管）：范围必须包含指导价 */
export const createGoodsSchema = z
  .object({
    name: z.string().trim().min(1, "请输入商品名").max(64, "商品名最多 64 字"),
    code: z
      .string()
      .trim()
      .min(1, "请输入商品编码")
      .max(32, "编码最多 32 字")
      .regex(/^[A-Z0-9_-]+$/, "编码仅允许大写字母、数字、下划线、连字符"),
    categoryId: z.string().uuid("分类 ID 须为 UUID").nullable().optional(),
    description: z.string().trim().max(500).nullable().optional(),
    imageUrl: z.string().trim().max(300).nullable().optional(),
    pricingType: z.enum(GOODS_PRICING_TYPES).default("FIXED"),
    unit: z.enum(GOODS_UNITS).default("份"),
    guidePrice: moneySchema,
    minPrice: moneySchema,
    maxPrice: moneySchema,
  })
  .refine((v) => v.minPrice <= v.guidePrice && v.guidePrice <= v.maxPrice, {
    message: "价格范围须满足：下限 ≤ 指导价 ≤ 上限",
  });
export type CreateGoodsInput = z.infer<typeof createGoodsSchema>;

export const updateGoodsSchema = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    categoryId: z.string().uuid("分类 ID 须为 UUID").nullable().optional(),
    description: z.string().trim().max(500).nullable().optional(),
    imageUrl: z.string().trim().max(300).nullable().optional(),
    pricingType: z.enum(GOODS_PRICING_TYPES).optional(),
    unit: z.enum(GOODS_UNITS).optional(),
    guidePrice: moneySchema.optional(),
    minPrice: moneySchema.optional(),
    maxPrice: moneySchema.optional(),
    status: z.enum(GOODS_STATUSES).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "至少修改一项" });
export type UpdateGoodsInput = z.infer<typeof updateGoodsSchema>;

/** 门店商品（门店维度：在售状态 + 实际售价，售价须落在总部给的范围内） */
export const storeGoodsSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  goodsId: z.string(),
  price: z.number(),
  status: z.enum(STORE_GOODS_STATUSES),
  /**
   * 运行时计算标记：当前售价是否落在品牌层最新 [minPrice, maxPrice] 之外。
   * 品牌层可独立调范围，不自动改写门店历史价；此标记让越界可见、可人工校正。
   */
  priceOutOfRange: z.boolean(),
  goods: goodsSchema.optional(),
  createdAt: z.string(),
});
export type StoreGoods = z.infer<typeof storeGoodsSchema>;

/** 门店上架商品：价格可省略（默认取指导价），但必须在范围内 */
export const createStoreGoodsSchema = z.object({
  goodsId: z.string().uuid("商品 ID 须为 UUID"),
  price: moneySchema.optional(),
});
export type CreateStoreGoodsInput = z.infer<typeof createStoreGoodsSchema>;

/** 门店改价 / 上下架：price 与 status 至少一项 */
export const updateStoreGoodsSchema = z
  .object({
    price: moneySchema.optional(),
    status: z.enum(STORE_GOODS_STATUSES).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "至少修改一项" });
export type UpdateStoreGoodsInput = z.infer<typeof updateStoreGoodsSchema>;

/** 门店商品列表查询 */
export const listStoreGoodsQuerySchema = pageQuerySchema.extend({
  status: z.enum(STORE_GOODS_STATUSES).optional(),
  categoryId: z.string().uuid().optional(),
  keyword: z.string().trim().max(64).optional(),
});
export type ListStoreGoodsQuery = z.infer<typeof listStoreGoodsQuerySchema>;

/** 商品库列表查询 */
export const listGoodsQuerySchema = pageQuerySchema.extend({
  categoryId: z.string().uuid().optional(),
  pricingType: z.enum(GOODS_PRICING_TYPES).optional(),
  keyword: z.string().trim().max(64).optional(),
});
export type ListGoodsQuery = z.infer<typeof listGoodsQuerySchema>;

/** 单条分发配置：一个授权组织节点 */
export const goodsScopeSchema = z.object({
  id: z.string(),
  goodsId: z.string(),
  orgUnitId: z.string(),
  createdAt: z.string(),
});
export type GoodsScope = z.infer<typeof goodsScopeSchema>;

/** 商品分发配置：策略 + 授权组织节点列表 */
export const goodsScopesResultSchema = z.object({
  goodsId: z.string(),
  distributionScope: z.enum(GOODS_DISTRIBUTION_SCOPES),
  scopes: z.array(goodsScopeSchema),
});
export type GoodsScopesResult = z.infer<typeof goodsScopesResultSchema>;

/**
 * 设置分发配置（全量替换，简单可靠）：
 * - ALL：全网可见，orgUnitIds 传空数组（后端强制清空）；
 * - PARTIAL：仅授权组织节点可见，门店经 org_closure 继承祖先授权。
 */
export const setGoodsScopesSchema = z.object({
  distributionScope: z.enum(GOODS_DISTRIBUTION_SCOPES),
  orgUnitIds: z.array(orgUnitIdSchema).max(500, "授权节点最多 500 个").default([]),
});
export type SetGoodsScopesInput = z.infer<typeof setGoodsScopesSchema>;

/** 门店可上架商品查询：该店可见、且尚未上架的品牌商品 */
export const availableGoodsQuerySchema = pageQuerySchema.extend({
  keyword: z.string().trim().max(64).optional(),
  categoryId: z.string().uuid().optional(),
});
export type AvailableGoodsQuery = z.infer<typeof availableGoodsQuerySchema>;
