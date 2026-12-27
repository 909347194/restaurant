import { z } from "zod";
import { pageQuerySchema } from "./api.js";
import { SUPPLIER_STATUSES } from "../constants/finance.js";

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式须为 YYYY-MM-DD")
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, "日期不存在");

/** 新增供应商（总部主数据；门店只读，用于采购单选择）。 */
export const createSupplierSchema = z.object({
  name: z.string().trim().min(1, "供应商名称不能为空").max(64, "供应商名称最多 64 字"),
  contactName: z.string().trim().max(32, "联系人最多 32 字").optional(),
  phone: z.string().trim().max(32, "联系电话最多 32 字").optional(),
  note: z.string().trim().max(200, "备注最多 200 字").optional(),
});
export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;

/** 修改供应商：名称 / 联系方式 / 备注 / 启停。停用不删历史单据与应付。 */
export const updateSupplierSchema = createSupplierSchema.partial().extend({
  status: z.enum(SUPPLIER_STATUSES).optional(),
});
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;

export const listSuppliersQuerySchema = z.object({
  keyword: z.string().trim().max(64).optional(),
  status: z.enum(SUPPLIER_STATUSES).optional(),
  page: pageQuerySchema.shape.page,
  pageSize: pageQuerySchema.shape.pageSize,
});
export type ListSuppliersQuery = z.infer<typeof listSuppliersQuerySchema>;

export const supplierSchema = z.object({
  id: z.string(),
  name: z.string(),
  contactName: z.string(),
  phone: z.string(),
  note: z.string(),
  status: z.enum(SUPPLIER_STATUSES),
  /** 累计应付（已审核入库金额，全周期）与未付余额，列表页直接看「欠这家多少」 */
  payableTotal: z.number(),
  unpaidBalance: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Supplier = z.infer<typeof supplierSchema>;

export const supplierListSchema = z.object({
  list: z.array(supplierSchema),
  total: z.number(),
});
export type SupplierList = z.infer<typeof supplierListSchema>;

/** 付款登记入参：金额 > 0，且不得超过未付余额（service 校验）。 */
export const createPayablePaymentSchema = z.object({
  amount: z.number().finite("金额须为数字").positive("付款金额须大于 0").max(100_000_000, "金额超出上限"),
  paidOn: isoDateSchema,
  method: z.enum(["BANK", "CASH", "WECHAT", "ALIPAY", "OTHER"]).default("BANK"),
  note: z.string().trim().max(200, "备注最多 200 字").optional(),
});
export type CreatePayablePaymentInput = z.infer<typeof createPayablePaymentSchema>;

export const payablePaymentSchema = z.object({
  id: z.string(),
  payableId: z.string(),
  amount: z.number(),
  paidOn: z.string(),
  method: z.string(),
  note: z.string(),
  operatorName: z.string(),
  createdAt: z.string(),
});
export type PayablePayment = z.infer<typeof payablePaymentSchema>;

export const payableSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  storeName: z.string(),
  supplierId: z.string().nullable(),
  supplierName: z.string(),
  purchaseOrderId: z.string().nullable(),
  purchaseOrderNo: z.string().nullable(),
  amount: z.number(),
  paidAmount: z.number(),
  balance: z.number(),
  status: z.enum(["UNPAID", "PARTIAL", "PAID"]),
  bizDate: z.string(),
  note: z.string(),
  payments: z.array(payablePaymentSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Payable = z.infer<typeof payableSchema>;

/** 应付列表查询：按业务日区间（缺省近 30 天）+ 门店 / 供应商 / 状态过滤。 */
export const listPayablesQuerySchema = z
  .object({
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
    supplierId: z.string().uuid("供应商 ID 须为 UUID").optional(),
    status: z.enum(["UNPAID", "PARTIAL", "PAID"]).optional(),
    page: pageQuerySchema.shape.page,
    pageSize: pageQuerySchema.shape.pageSize,
  })
  .refine((v) => !v.startDate || !v.endDate || v.startDate <= v.endDate, {
    message: "开始日期不能晚于结束日期",
    path: ["startDate"],
  });
export type ListPayablesQuery = z.infer<typeof listPayablesQuerySchema>;

export const payableSummarySchema = z.object({
  range: z.object({ startDate: z.string(), endDate: z.string() }),
  /** 区间内新增应付（审核入库金额） */
  incurredAmount: z.number(),
  /** 区间内登记付款合计（按付款日） */
  paidAmount: z.number(),
  /** 截至区间末的未付余额（历史累计，不按区间截断） */
  openBalance: z.number(),
  /** 未付清的单据数（历史累计，与 openBalance 同口径） */
  openCount: z.number(),
  /** 区间内新增应付的单数 / 涉及的供应商家数 */
  orderCount: z.number(),
  supplierCount: z.number(),
  byStore: z.array(
    z.object({ storeId: z.string(), storeName: z.string(), incurredAmount: z.number(), openBalance: z.number() }),
  ),
  bySupplier: z.array(
    z.object({ supplierId: z.string().nullable(), supplierName: z.string(), incurredAmount: z.number(), openBalance: z.number() }),
  ),
});
export type PayableSummary = z.infer<typeof payableSummarySchema>;

export const payableListSchema = z.object({
  range: z.object({ startDate: z.string(), endDate: z.string() }),
  list: z.array(payableSchema),
  total: z.number(),
});
export type PayableList = z.infer<typeof payableListSchema>;
