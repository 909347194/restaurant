import { z } from "zod";
import { ORDER_ADJUSTMENT_TYPES } from "../constants/order-adjustment.js";
import { pageQuerySchema } from "./api.js";

/**
 * 售后调整明细入参：退菜必须指定订单行与数量。
 * 金额不在入参中给 RETURN_ITEM——后端按订单行快照计算，避免前端伪造金额。
 */
export const createOrderAdjustmentItemSchema = z.object({
  orderItemId: z.string().uuid("订单行 ID 须为 UUID"),
  quantity: z.number().int().positive("退菜数量须为正整数").max(9999),
});
export type CreateOrderAdjustmentItemInput = z.infer<typeof createOrderAdjustmentItemSchema>;

/** 售后调整入参：退款/折扣传 amount，退菜传 items。 */
export const createOrderAdjustmentSchema = z
  .object({
    orderId: z.string().uuid("订单 ID 须为 UUID"),
    type: z.enum(ORDER_ADJUSTMENT_TYPES),
    /** 退款/折扣必填；退菜不传，由后端按订单行快照计算 */
    amount: z.number().positive("调整金额须大于 0").max(999999.99).optional(),
    /** 退菜必填；退款/折扣不传 */
    reason: z.string().trim().min(2, "调整原因至少 2 个字").max(200),
    items: z.array(createOrderAdjustmentItemSchema).min(1).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.type === "RETURN_ITEM") {
      if (!value.items || value.items.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["items"],
          message: "退菜必须指定订单行与数量",
        });
      }
      if (value.amount !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["amount"],
          message: "退菜金额由服务端按订单行快照计算，不可手动传入",
        });
      }
      return;
    }

    if (value.amount === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["amount"],
        message: "退款与折扣必须填写金额",
      });
    }
    if (value.items && value.items.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["items"],
        message: "退款与折扣不可指定退菜明细",
      });
    }
  });
export type CreateOrderAdjustmentInput = z.infer<typeof createOrderAdjustmentSchema>;

/** 售后调整明细输出：金额均为正数，语义由 type 决定。 */
export const orderAdjustmentItemSchema = z.object({
  id: z.string(),
  orderAdjustmentId: z.string(),
  orderItemId: z.string(),
  lineNo: z.number().int(),
  goodsName: z.string(),
  quantity: z.number().int(),
  amount: z.number(),
});
export type OrderAdjustmentItem = z.infer<typeof orderAdjustmentItemSchema>;

/** 售后调整输出。 */
export const orderAdjustmentSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  /** 列表查询时关联订单号；订单详情附带时可省略 */
  orderNo: z.string().optional(),
  storeId: z.string(),
  type: z.enum(ORDER_ADJUSTMENT_TYPES),
  amount: z.number(),
  reason: z.string(),
  operatorId: z.string(),
  operatorName: z.string(),
  createdAt: z.string(),
  items: z.array(orderAdjustmentItemSchema).optional(),
});
export type OrderAdjustment = z.infer<typeof orderAdjustmentSchema>;

/** 售后调整列表查询。 */
export const listOrderAdjustmentsQuerySchema = pageQuerySchema.extend({
  orderId: z.string().uuid("订单 ID 须为 UUID").optional(),
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  type: z.enum(ORDER_ADJUSTMENT_TYPES).optional(),
});
export type ListOrderAdjustmentsQuery = z.infer<typeof listOrderAdjustmentsQuerySchema>;
