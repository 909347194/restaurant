import { z } from "zod";
import {
  INVENTORY_MOVEMENT_TYPES,
  PURCHASE_ORDER_STATUSES,
} from "../constants/stock.js";
import { writeSourceSchema } from "./source.js";
import { pageQuerySchema } from "./api.js";

/**
 * 采购单明细入参：
 * 金额不在入参中给——后端按数量 × 单价算，避免前端伪造金额。
 * goodsId 必须是品牌商品库中的商品（门店维度库存挂门店 × 商品）。
 */
export const createPurchaseItemSchema = z.object({
  goodsId: z.string().uuid("商品 ID 须为 UUID"),
  quantity: z.number().positive("入库数量须大于 0").max(999999.999),
  unitCost: z.number().positive("单价须大于 0").max(999999.99),
});
export type CreatePurchaseItemInput = z.infer<typeof createPurchaseItemSchema>;

/** 采购单入参：门店必填，供应商与备注可选；至少一条明细。 */
/** 金额上限：与 DB total_amount numeric(10,2) 对齐，避免通过校验后写库溢出报错。 */
export const PURCHASE_AMOUNT_LIMIT = 99_999_999.99;

export const createPurchaseSchema = z
  .object({
    storeId: z.string().uuid("门店 ID 须为 UUID"),
    supplierName: z.string().trim().min(1, "供应商名称不能为空").max(64).optional(),
    note: z.string().trim().max(200).optional(),
    items: z.array(createPurchaseItemSchema).min(1, "至少填写一条入库明细"),
  })
  .superRefine((data, ctx) => {
    // B5：单条金额与合计都不得溢出 DB numeric(10,2)，否则写库抛 500 而非 400
    let total = 0;
    data.items.forEach((item, i) => {
      const amount = Math.round(item.quantity * item.unitCost * 100) / 100;
      if (amount > PURCHASE_AMOUNT_LIMIT) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["items", i],
          message: "单条金额超出上限",
        });
      }
      total += amount;
    });
    if (Math.round(total * 100) / 100 > PURCHASE_AMOUNT_LIMIT) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["items"], message: "采购单合计金额超出上限" });
    }
  });
export type CreatePurchaseInput = z.infer<typeof createPurchaseSchema>;

/** 采购单明细输出。 */
export const purchaseItemSchema = z.object({
  id: z.string(),
  purchaseOrderId: z.string(),
  goodsId: z.string(),
  goodsName: z.string(),
  unit: z.string(),
  quantity: z.number(),
  unitCost: z.number(),
  amount: z.number(),
});
export type PurchaseItem = z.infer<typeof purchaseItemSchema>;

/** 采购单输出：列表与详情同结构，详情带 items。 */
export const purchaseOrderSchema = z.object({
  id: z.string(),
  orderNo: z.string(),
  storeId: z.string(),
  storeName: z.string().optional(),
  supplierName: z.string().nullable(),
  status: z.enum(PURCHASE_ORDER_STATUSES),
  totalAmount: z.number(),
  note: z.string().nullable(),
  operatorId: z.string(),
  operatorName: z.string(),
  approvedByName: z.string().nullable(),
  approvedAt: z.string().nullable(),
  /** 建单来源端 */
  source: writeSourceSchema,
  /** 审核（入库）来源端；未审核为空。据此分辨「谁在哪个端把货入的账」 */
  approvedSource: writeSourceSchema.nullable(),
  createdAt: z.string(),
  items: z.array(purchaseItemSchema).optional(),
});
export type PurchaseOrder = z.infer<typeof purchaseOrderSchema>;

/** 采购单列表查询。 */
export const listPurchasesQuerySchema = pageQuerySchema.extend({
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  status: z.enum(PURCHASE_ORDER_STATUSES).optional(),
});
export type ListPurchasesQuery = z.infer<typeof listPurchasesQuerySchema>;

/** 库存台账行：门店 × 商品，数量与移动加权平均成本。 */
export const inventorySchema = z.object({
  id: z.string(),
  storeId: z.string(),
  storeName: z.string().optional(),
  goodsId: z.string(),
  goodsName: z.string(),
  goodsCode: z.string(),
  unit: z.string(),
  quantity: z.number(),
  avgCost: z.number(),
  amount: z.number(),
  updatedAt: z.string(),
});
export type Inventory = z.infer<typeof inventorySchema>;

/** 库存台账查询。 */
export const listInventoryQuerySchema = pageQuerySchema.extend({
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  keyword: z.string().trim().max(50).optional(),
});
export type ListInventoryQuery = z.infer<typeof listInventoryQuerySchema>;

/** 库存流水输出：所有库存增减的审计留痕。 */
export const inventoryMovementSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  goodsId: z.string(),
  goodsName: z.string().optional(),
  type: z.enum(INVENTORY_MOVEMENT_TYPES),
  qtyDelta: z.number(),
  avgCostAfter: z.number(),
  refType: z.string().nullable(),
  refId: z.string().nullable(),
  reason: z.string().nullable().optional(),
  operatorId: z.string(),
  operatorName: z.string(),
  /** 写操作来源端（desktop-workbench 门店主写 / web 总部兜底 / system 自动扣减冲回） */
  source: writeSourceSchema,
  createdAt: z.string(),
});
export type InventoryMovement = z.infer<typeof inventoryMovementSchema>;

/** 库存流水查询（按商品/门店），供台账行下钻。 */
export const listInventoryMovementsQuerySchema = pageQuerySchema.extend({
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  goodsId: z.string().uuid("商品 ID 须为 UUID").optional(),
  type: z.enum(INVENTORY_MOVEMENT_TYPES).optional(),
});
export type ListInventoryMovementsQuery = z.infer<typeof listInventoryMovementsQuerySchema>;

/**
 * B3 盘点调整：把某店某商品的账面数量校正为实际盘点数量。
 * 采用「设目标值」而非「增减量」，避免并发下两次增量相互覆盖；
 * reason 必填，作为审计留痕（误审核纠正、盘盈、盘亏均需说明）。
 */
export const adjustInventorySchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  goodsId: z.string().uuid("商品 ID 须为 UUID"),
  targetQuantity: z.number().min(0, "盘点数量不得为负").max(999999999.999),
  reason: z.string().trim().min(1, "盘点原因不能为空").max(200),
});
export type AdjustInventoryInput = z.infer<typeof adjustInventorySchema>;
