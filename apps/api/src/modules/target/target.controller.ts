/** target controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { listTargetsQuerySchema, upsertTargetSchema } from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import { deleteTarget, listTargets, upsertTarget } from "./target.service.js";

export async function listTargetsHandler(req: Request, res: Response): Promise<void> {
  success(res, await listTargets(listTargetsQuerySchema.parse(req.query)));
}

export async function upsertTargetHandler(req: Request, res: Response): Promise<void> {
  success(res, await upsertTarget(upsertTargetSchema.parse(req.body)));
}

export async function deleteTargetHandler(req: Request, res: Response): Promise<void> {
  await deleteTarget(String(req.params.id));
  success(res, { ok: true });
}
