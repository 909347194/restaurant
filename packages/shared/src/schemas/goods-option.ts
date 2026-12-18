import { z } from "zod";
import {
  GOODS_SKU_STATUSES,
  OPTION_GROUP_SELECT_MODES,
  OPTION_GROUP_STATUSES,
  OPTION_STATUSES,
} from "../constants/goods-option.js";

/** 差价：可正可负，最多两位小数（与价格口径一致） */
const priceAdjustSchema = z
  .number()
  .finite()
  .min(-999_999.99, "差价不能小于 -999999.99")
  .max(999_999.99, "差价不能大于 999999.99")
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "差价最多两位小数");

/** 规格 SKU 输出 */
export const goodsSkuSchema = z.object({
  id: z.string(),
  goodsId: z.string(),
  code: z.string(),
  name: z.string(),
  priceAdjust: z.number(),
  sortOrder: z.number().int(),
  status: z.enum(GOODS_SKU_STATUSES),
  createdAt: z.string(),
});
export type GoodsSku = z.infer<typeof goodsSkuSchema>;

export const createGoodsSkuSchema = z.object({
  code: z.string().trim().min(1, "规格编码不能为空").max(32),
  name: z.string().trim().min(1, "规格名称不能为空").max(32),
  priceAdjust: priceAdjustSchema.default(0),
  sortOrder: z.number().int().default(0),
});
export type CreateGoodsSkuInput = z.infer<typeof createGoodsSkuSchema>;

export const updateGoodsSkuSchema = z.object({
  name: z.string().trim().min(1).max(32).optional(),
  priceAdjust: priceAdjustSchema.optional(),
  sortOrder: z.number().int().optional(),
  status: z.enum(GOODS_SKU_STATUSES).optional(),
});
export type UpdateGoodsSkuInput = z.infer<typeof updateGoodsSkuSchema>;

/** 选项输出 */
export const optionSchema = z.object({
  id: z.string(),
  groupId: z.string(),
  name: z.string(),
  priceAdjust: z.number(),
  sortOrder: z.number().int(),
  status: z.enum(OPTION_STATUSES),
  createdAt: z.string(),
});
export type Option = z.infer<typeof optionSchema>;

export const createOptionSchema = z.object({
  name: z.string().trim().min(1, "选项名称不能为空").max(32),
  priceAdjust: priceAdjustSchema.default(0),
  sortOrder: z.number().int().default(0),
});
export type CreateOptionInput = z.infer<typeof createOptionSchema>;

export const updateOptionSchema = z.object({
  name: z.string().trim().min(1).max(32).optional(),
  priceAdjust: priceAdjustSchema.optional(),
  sortOrder: z.number().int().optional(),
  status: z.enum(OPTION_STATUSES).optional(),
});
export type UpdateOptionInput = z.infer<typeof updateOptionSchema>;

/** 选项组输出（列表可带 options） */
export const optionGroupSchema = z.object({
  id: z.string(),
  goodsId: z.string(),
  name: z.string(),
  selectMode: z.enum(OPTION_GROUP_SELECT_MODES),
  required: z.boolean(),
  sortOrder: z.number().int(),
  status: z.enum(OPTION_GROUP_STATUSES),
  createdAt: z.string(),
  options: z.array(optionSchema).optional(),
});
export type OptionGroup = z.infer<typeof optionGroupSchema>;

export const createOptionGroupSchema = z.object({
  name: z.string().trim().min(1, "选项组名称不能为空").max(32),
  selectMode: z.enum(OPTION_GROUP_SELECT_MODES).default("SINGLE"),
  required: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
});
export type CreateOptionGroupInput = z.infer<typeof createOptionGroupSchema>;

export const updateOptionGroupSchema = z.object({
  name: z.string().trim().min(1).max(32).optional(),
  selectMode: z.enum(OPTION_GROUP_SELECT_MODES).optional(),
  required: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  status: z.enum(OPTION_GROUP_STATUSES).optional(),
});
export type UpdateOptionGroupInput = z.infer<typeof updateOptionGroupSchema>;

/** 订单行选项快照项（下单时写死，不 JOIN 实时选项） */
export const modifierSnapshotSchema = z.object({
  groupId: z.string(),
  groupName: z.string(),
  optionId: z.string(),
  optionName: z.string(),
  priceAdjust: z.number(),
});
export type ModifierSnapshot = z.infer<typeof modifierSnapshotSchema>;
