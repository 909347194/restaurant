/** stock controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { page, success } from "../../core/response/index.js";
import {
  adjustInventorySchema,
  createPurchaseSchema,
  listInventoryMovementsQuerySchema,
  listInventoryQuerySchema,
  listPurchasesQuerySchema,
} from "./stock.schema.js";
import {
  adjustInventory,
  approvePurchase,
  createPurchase,
  getPurchase,
  listInventory,
  listInventoryMovements,
  listPurchases,
} from "./stock.service.js";

// ---------- 采购单 ----------

export async function listPurchasesHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listPurchases(listPurchasesQuerySchema.parse(req.query));
  page(res, list, total);
}

export async function getPurchaseHandler(req: Request, res: Response): Promise<void> {
  success(res, await getPurchase(String(req.params.id)));
}

export async function createPurchaseHandler(req: Request, res: Response): Promise<void> {
  success(res, await createPurchase(createPurchaseSchema.parse(req.body)), 201);
}

export async function approvePurchaseHandler(req: Request, res: Response): Promise<void> {
  success(res, await approvePurchase(String(req.params.id)));
}

// ---------- 库存台账 ----------

export async function listInventoryHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listInventory(listInventoryQuerySchema.parse(req.query));
  page(res, list, total);
}

export async function listInventoryMovementsHandler(req: Request, res: Response): Promise<void> {
  const query = listInventoryMovementsQuerySchema.parse(req.query);
  const { list, total } = await listInventoryMovements(query);
  page(res, list, total);
}

/** B3：盘点调整（设目标数量，差额写流水） */
export async function adjustInventoryHandler(req: Request, res: Response): Promise<void> {
  success(res, await adjustInventory(adjustInventorySchema.parse(req.body)));
}
