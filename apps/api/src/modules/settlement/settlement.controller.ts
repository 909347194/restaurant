import type { Request, Response } from "express";
import {
  listSettlementsQuerySchema,
  lockSettlementSchema,
  unlockSettlementSchema,
} from "./settlement.schema.js";
import { page, success } from "../../core/response/index.js";
import {
  getSettlement,
  listSettlements,
  lockSettlement,
  unlockSettlement,
} from "./settlement.service.js";

export async function listSettlementsHandler(req: Request, res: Response): Promise<void> {
  const result = await listSettlements(listSettlementsQuerySchema.parse(req.query));
  page(res, result.list, result.total);
}

export async function getSettlementHandler(req: Request, res: Response): Promise<void> {
  success(res, await getSettlement(String(req.params.id)));
}

/** 日结锁定：幂等，已锁定直接返回当前单。 */
export async function lockSettlementHandler(req: Request, res: Response): Promise<void> {
  success(res, await lockSettlement(lockSettlementSchema.parse(req.body)), 201);
}

/** 反结：原因必填，写审计。 */
export async function unlockSettlementHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await unlockSettlement(String(req.params.id), unlockSettlementSchema.parse(req.body)),
  );
}
