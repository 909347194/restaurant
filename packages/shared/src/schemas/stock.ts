import { z } from "zod";
import {
  INVENTORY_COUNT_ITEMS_MAX,
  INVENTORY_COUNT_REVIEW_ACTIONS,
  INVENTORY_COUNT_STATUSES,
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
    /** 供应商主数据 ID（可选）：传了就以主数据名称快照为准，库存与应付都挂同一供应商 */
    supplierId: z.string().uuid("供应商 ID 须为 UUID").optional(),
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
  /** 供应商主数据 ID（可选：支持只填名称的历史/临时供应商，应付仍按名称快照生成） */
  supplierId: z.string().nullable().optional(),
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
 * 盘点单（2026-12-21 起替代原「直接盘点调整」）：
 * 门店在桌面工作台录入实盘数（收集信息）→ 管理端核对（确认调账 / 驳回）。
 * 录入阶段只快照账面数量，**不改库存**；核对确认时按「实盘 − 提交时账面」的差额调账，
 * 保留提交后发生的销售扣减等变动（不把账面硬设为实盘数）。
 */
export const inventoryCountItemInputSchema = z.object({
  goodsId: z.string().uuid("商品 ID 须为 UUID"),
  countedQuantity: z.number().min(0, "实盘数量不得为负").max(999999999.999),
});
export type InventoryCountItemInput = z.infer<typeof inventoryCountItemInputSchema>;

export const createInventoryCountSchema = z
  .object({
    storeId: z.string().uuid("门店 ID 须为 UUID"),
    note: z.string().trim().max(200).optional(),
    items: z
      .array(inventoryCountItemInputSchema)
      .min(1, "至少录入一条盘点明细")
      .max(INVENTORY_COUNT_ITEMS_MAX, `单张盘点单最多 ${INVENTORY_COUNT_ITEMS_MAX} 条明细`),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    data.items.forEach((item, i) => {
      if (seen.has(item.goodsId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["items", i, "goodsId"],
          message: "同一商品只能录入一行",
        });
      }
      seen.add(item.goodsId);
    });
  });
export type CreateInventoryCountInput = z.infer<typeof createInventoryCountSchema>;

/** 盘点单明细：bookQuantity 为提交时账面快照，diff = 实盘 − 账面（服务端算好落库）。 */
export const inventoryCountItemSchema = z.object({
  id: z.string(),
  countId: z.string(),
  goodsId: z.string(),
  goodsName: z.string(),
  unit: z.string(),
  bookQuantity: z.number(),
  countedQuantity: z.number(),
  diff: z.number(),
});
export type InventoryCountItem = z.infer<typeof inventoryCountItemSchema>;

export const inventoryCountSchema = z.object({
  id: z.string(),
  countNo: z.string(),
  storeId: z.string(),
  storeName: z.string().optional(),
  status: z.enum(INVENTORY_COUNT_STATUSES),
  note: z.string().nullable(),
  createdById: z.string(),
  createdByName: z.string(),
  createdAt: z.string(),
  reviewedByName: z.string().nullable(),
  reviewedAt: z.string().nullable(),
  /** 核对意见 / 驳回原因（驳回必填） */
  reviewNote: z.string().nullable(),
  /** 录入来源端（桌面工作台） */
  source: writeSourceSchema,
  /** 核对来源端（管理端 web）；未核对为空 */
  reviewedSource: writeSourceSchema.nullable(),
  items: z.array(inventoryCountItemSchema).optional(),
});
export type InventoryCount = z.infer<typeof inventoryCountSchema>;

export const listInventoryCountsQuerySchema = pageQuerySchema.extend({
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  status: z.enum(INVENTORY_COUNT_STATUSES).optional(),
});
export type ListInventoryCountsQuery = z.infer<typeof listInventoryCountsQuerySchema>;

/** 管理端核对盘点单：CONFIRM 确认调账 / REJECT 驳回（驳回必须写原因）。 */
export const reviewInventoryCountSchema = z
  .object({
    action: z.enum(INVENTORY_COUNT_REVIEW_ACTIONS),
    note: z.string().trim().max(200).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.action === "REJECT" && !data.note?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["note"],
        message: "驳回须填写原因",
      });
    }
  });
export type ReviewInventoryCountInput = z.infer<typeof reviewInventoryCountSchema>;
