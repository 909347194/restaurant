/** cash-shift controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { success } from "../../core/response/index.js";
import { createCashShiftSchema, listCashShiftsQuerySchema } from "./cash-shift.schema.js";
import { createCashShift, getCashShift, listCashShifts } from "./cash-shift.service.js";

export async function createCashShiftHandler(req: Request, res: Response): Promise<void> {
  success(res, await createCashShift(createCashShiftSchema.parse(req.body)), 201);
}

export async function listCashShiftsHandler(req: Request, res: Response): Promise<void> {
  success(res, await listCashShifts(listCashShiftsQuerySchema.parse(req.query)));
}

export async function getCashShiftHandler(req: Request, res: Response): Promise<void> {
  success(res, await getCashShift(String(req.params.id)));
}
