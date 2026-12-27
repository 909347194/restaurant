/** payable controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import {
  createPayablePaymentSchema,
  createSupplierSchema,
  listPayablesQuerySchema,
  listSuppliersQuerySchema,
  updateSupplierSchema,
} from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import {
  createSupplier,
  getPayable,
  getPayableSummary,
  listPayables,
  listSuppliers,
  registerPayablePayment,
  updateSupplier,
} from "./payable.service.js";

// ---------- 供应商 ----------
export async function listSuppliersHandler(req: Request, res: Response): Promise<void> {
  success(res, await listSuppliers(listSuppliersQuerySchema.parse(req.query)));
}

export async function createSupplierHandler(req: Request, res: Response): Promise<void> {
  success(res, await createSupplier(createSupplierSchema.parse(req.body)), 201);
}

export async function updateSupplierHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateSupplier(String(req.params.id), updateSupplierSchema.parse(req.body)));
}

// ---------- 应付 ----------
export async function listPayablesHandler(req: Request, res: Response): Promise<void> {
  success(res, await listPayables(listPayablesQuerySchema.parse(req.query)));
}

export async function payableSummaryHandler(req: Request, res: Response): Promise<void> {
  success(res, await getPayableSummary(listPayablesQuerySchema.parse(req.query)));
}

export async function getPayableHandler(req: Request, res: Response): Promise<void> {
  success(res, await getPayable(String(req.params.id)));
}

export async function registerPaymentHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await registerPayablePayment(String(req.params.id), createPayablePaymentSchema.parse(req.body)),
    201,
  );
}
