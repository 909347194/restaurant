import type { Request, Response } from "express";
import {
  listSettlementsQuerySchema,
  lockSettlementSchema,
  reconciliationQuerySchema,
  todaySettlementLockQuerySchema,
  unlockSettlementSchema,
} from "./settlement.schema.js";
import { page, success } from "../../core/response/index.js";
import {
  getReconciliation,
  getSettlement,
  getTodayLock,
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

/** 日结对账清单：某店某营业日的收款明细 + 按支付方式小计 + 缺流水号统计（只读） */
export async function getReconciliationHandler(req: Request, res: Response): Promise<void> {
  success(res, await getReconciliation(reconciliationQuerySchema.parse(req.query)));
}

/** 前厅今日锁定状态（最小只读，不需 settlement:read；门店范围由 service 校验） */
export async function getTodayLockHandler(req: Request, res: Response): Promise<void> {
  success(res, await getTodayLock(todaySettlementLockQuerySchema.parse(req.query).storeId));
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
