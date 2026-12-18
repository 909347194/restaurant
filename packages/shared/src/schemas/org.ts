import { z } from "zod";
import {
  DISH_STATUSES,
  ORG_UNIT_STATUSES,
  ORG_UNIT_TYPES,
  STORE_DISH_STATUSES,
} from "../constants/org.js";
import { phoneSchema } from "./employee.js";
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

/** 门店（挂在 STORE 类型组织单元上的经营实体） */
export const storeSchema = z.object({
  id: z.string(),
  orgUnitId: z.string(),
  name: z.string(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  businessHours: z.string().nullable(),
  status: z.enum(ORG_UNIT_STATUSES),
  createdAt: z.string(),
});
export type Store = z.infer<typeof storeSchema>;

/** 新建门店：关联一个 STORE 类型组织单元，一一对应 */
export const createStoreSchema = z.object({
  orgUnitId: orgUnitIdSchema,
  address: z.string().trim().max(200).nullable().optional(),
  phone: phoneSchema.nullable().optional(),
  businessHours: z.string().trim().max(100).nullable().optional(),
});
export type CreateStoreInput = z.infer<typeof createStoreSchema>;

export const updateStoreSchema = z
  .object({
    address: z.string().trim().max(200).nullable().optional(),
    phone: phoneSchema.nullable().optional(),
    businessHours: z.string().trim().max(100).nullable().optional(),
    status: z.enum(ORG_UNIT_STATUSES).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "至少修改一项" });
export type UpdateStoreInput = z.infer<typeof updateStoreSchema>;

/** 品牌菜品库（总部维护：指导价 + 门店可改价范围） */
export const dishSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  category: z.string().nullable(),
  description: z.string().nullable(),
  imageUrl: z.string().nullable(),
  /** 指导价（总部定） */
  guidePrice: z.number(),
  /** 允许门店改价的下限 */
  minPrice: z.number(),
  /** 允许门店改价的上限 */
  maxPrice: z.number(),
  status: z.enum(DISH_STATUSES),
  createdAt: z.string(),
});
export type Dish = z.infer<typeof dishSchema>;

/** 金额：非负、两位小数 */
const moneySchema = z
  .number()
  .finite()
  .min(0, "价格不能为负")
  .max(999_999.99, "价格超出范围")
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "价格最多两位小数");

/** 新建菜品（仅总部/超管）：范围必须包含指导价 */
export const createDishSchema = z
  .object({
    name: z.string().trim().min(1, "请输入菜品名").max(64, "菜品名最多 64 字"),
    code: z
      .string()
      .trim()
      .min(1, "请输入菜品编码")
      .max(32, "编码最多 32 字")
      .regex(/^[A-Z0-9_-]+$/, "编码仅允许大写字母、数字、下划线、连字符"),
    category: z.string().trim().max(32).nullable().optional(),
    description: z.string().trim().max(500).nullable().optional(),
    imageUrl: z.string().trim().max(300).nullable().optional(),
    guidePrice: moneySchema,
    minPrice: moneySchema,
    maxPrice: moneySchema,
  })
  .refine((v) => v.minPrice <= v.guidePrice && v.guidePrice <= v.maxPrice, {
    message: "价格范围须满足：下限 ≤ 指导价 ≤ 上限",
  });
export type CreateDishInput = z.infer<typeof createDishSchema>;

export const updateDishSchema = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    category: z.string().trim().max(32).nullable().optional(),
    description: z.string().trim().max(500).nullable().optional(),
    imageUrl: z.string().trim().max(300).nullable().optional(),
    guidePrice: moneySchema.optional(),
    minPrice: moneySchema.optional(),
    maxPrice: moneySchema.optional(),
    status: z.enum(DISH_STATUSES).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "至少修改一项" });
export type UpdateDishInput = z.infer<typeof updateDishSchema>;

/** 门店菜品（门店维度：在售状态 + 实际售价，售价须落在总部给的范围内） */
export const storeDishSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  dishId: z.string(),
  price: z.number(),
  status: z.enum(STORE_DISH_STATUSES),
  dish: dishSchema.optional(),
  createdAt: z.string(),
});
export type StoreDish = z.infer<typeof storeDishSchema>;

/** 门店上架菜品：价格可省略（默认取指导价），但必须在范围内 */
export const createStoreDishSchema = z.object({
  dishId: z.string().uuid("菜品 ID 须为 UUID"),
  price: moneySchema.optional(),
});
export type CreateStoreDishInput = z.infer<typeof createStoreDishSchema>;

/** 门店改价 / 上下架：price 与 status 至少一项 */
export const updateStoreDishSchema = z
  .object({
    price: moneySchema.optional(),
    status: z.enum(STORE_DISH_STATUSES).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "至少修改一项" });
export type UpdateStoreDishInput = z.infer<typeof updateStoreDishSchema>;

/** 门店菜品列表查询 */
export const listStoreDishesQuerySchema = pageQuerySchema.extend({
  status: z.enum(STORE_DISH_STATUSES).optional(),
  category: z.string().trim().max(32).optional(),
  keyword: z.string().trim().max(64).optional(),
});
export type ListStoreDishesQuery = z.infer<typeof listStoreDishesQuerySchema>;

/** 菜品库列表查询 */
export const listDishesQuerySchema = pageQuerySchema.extend({
  status: z.enum(DISH_STATUSES).optional(),
  keyword: z.string().trim().max(64).optional(),
});
export type ListDishesQuery = z.infer<typeof listDishesQuerySchema>;
