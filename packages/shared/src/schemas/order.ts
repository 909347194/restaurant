import { z } from "zod";
import {
  KDS_TICKET_STATUSES,
  ORDER_DINE_TYPES,
  ORDER_STATUSES,
  ORDER_TARGET_STATUSES,
} from "../constants/order.js";
import { pageQuerySchema } from "./api.js";
import { modifierSnapshotSchema } from "./goods-option.js";
import { orderAdjustmentSchema } from "./order-adjustment.js";

/** 订单行入参：指定门店商品 + 数量或重量；金额由后端按门店售价算，不信任前端 */
export const createOrderItemSchema = z
  .object({
    storeGoodsId: z.string().uuid("门店商品 ID 须为 UUID"),
    /** 计件数量；称重商品可不传（默认 1） */
    quantity: z.number().int().positive().min(1).optional(),
    /** 称重重量（>0）；称重商品必填，单位取商品 unit */
    weight: z.number().positive().max(99999.999).optional(),
    /** 规格 ID（二期）：有规格的商品必选，无规格的商品不可传 */
    skuId: z.string().uuid("规格 ID 须为 UUID").optional(),
    /** 选项 ID 列表（二期）：单选组最多一项，必选组至少一项 */
    optionIds: z.array(z.string().uuid("选项 ID 须为 UUID")).optional(),
    remark: z.string().trim().max(100).optional(),
  })
  .refine((v) => v.quantity !== undefined || v.weight !== undefined, {
    message: "数量或重量至少填一项",
  });
export type CreateOrderItemInput = z.infer<typeof createOrderItemSchema>;

/** 下单入参：storeId 显式传入（代客下单要指定门店），后端校验数据范围 */
export const createOrderSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  items: z.array(createOrderItemSchema).min(1, "至少点一样商品"),
  dineType: z.enum(ORDER_DINE_TYPES).default("DINE_IN"),
  tableNo: z.string().trim().max(16).optional(),
  remark: z.string().trim().max(200).optional(),
});
export type CreateOrderInput = z.infer<typeof createOrderSchema>;

/** 订单行（快照输出） */
export const orderItemSchema = z.object({
  id: z.string(),
  lineNo: z.number().int(),
  storeGoodsId: z.string().nullable(),
  goodsId: z.string().nullable(),
  goodsName: z.string(),
  unitPrice: z.number(),
  pricingType: z.enum(["FIXED", "WEIGHTED"]),
  unit: z.string(),
  quantity: z.number().int(),
  weight: z.number().nullable(),
  lineAmount: z.number(),
  remark: z.string().nullable(),
  /** 二期快照：规格写死名称与差价；选项写死名称和差价数组 */
  skuId: z.string().nullable(),
  skuName: z.string().nullable(),
  skuPriceAdjust: z.number(),
  modifiersSnapshot: z.array(modifierSnapshotSchema),
});
export type OrderItem = z.infer<typeof orderItemSchema>;

/** 订单头输出（详情含 items；列表可不含） */
export const orderSchema = z.object({
  id: z.string(),
  orderNo: z.string(),
  storeId: z.string(),
  status: z.enum(ORDER_STATUSES),
  dineType: z.enum(ORDER_DINE_TYPES),
  tableNo: z.string().nullable(),
  totalAmount: z.number(),
  createdBy: z.string(),
  remark: z.string().nullable(),
  createdAt: z.string(),
  paidAt: z.string().nullable(),
  preparingAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  items: z.array(orderItemSchema).optional(),
  /** 详情附带售后记录；列表不返回，避免大对象 */
  adjustments: z.array(orderAdjustmentSchema).optional(),
});
export type Order = z.infer<typeof orderSchema>;

/** 订单列表查询 */
export const listOrdersQuerySchema = pageQuerySchema.extend({
  storeId: z.string().uuid().optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  keyword: z.string().trim().max(64).optional(),
});
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;

/** KDS 工单查询 */
export const kdsTicketsQuerySchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  status: z.array(z.enum(KDS_TICKET_STATUSES)).optional(),
});
export type KdsTicketsQuery = z.infer<typeof kdsTicketsQuerySchema>;

/** 状态流转入参：目标状态，仅允许 PAID / PREPARING / COMPLETED / CANCELLED（CREATED 不可回退） */
export const updateOrderStatusSchema = z.object({
  status: z.enum(ORDER_TARGET_STATUSES),
});
export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>;
