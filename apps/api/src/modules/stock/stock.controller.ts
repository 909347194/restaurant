/** stock controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { page, success } from "../../core/response/index.js";
import {
  createInventoryCountSchema,
  createPurchaseSchema,
  listInventoryCountsQuerySchema,
  listInventoryMovementsQuerySchema,
  listInventoryQuerySchema,
  listPurchasesQuerySchema,
  reviewInventoryCountSchema,
} from "./stock.schema.js";
import {
  approvePurchase,
  createInventoryCount,
  createPurchase,
  getInventoryCount,
  getPurchase,
  listInventory,
  listInventoryCounts,
  listInventoryMovements,
  listPurchases,
  reviewInventoryCount,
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

// ---------- 盘点单（门店录入 → 管理端核对） ----------

export async function listInventoryCountsHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listInventoryCounts(listInventoryCountsQuerySchema.parse(req.query));
  page(res, list, total);
}

export async function getInventoryCountHandler(req: Request, res: Response): Promise<void> {
  success(res, await getInventoryCount(String(req.params.id)));
}

/** 门店录入盘点单（桌面工作台）：只快照账面与实盘，不改库存。 */
export async function createInventoryCountHandler(req: Request, res: Response): Promise<void> {
  success(res, await createInventoryCount(createInventoryCountSchema.parse(req.body)), 201);
}

/** 管理端核对盘点单：CONFIRM 按差额调账写流水 / REJECT 驳回（原因必填）。 */
export async function reviewInventoryCountHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await reviewInventoryCount(String(req.params.id), reviewInventoryCountSchema.parse(req.body)),
  );
}
