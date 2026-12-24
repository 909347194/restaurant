/** kds controller：校验入参、调 service、组织响应；无 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { kdsConfigQuerySchema, kdsTicketsQuerySchema } from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import { getKdsConfig, listTickets } from "./kds.service.js";

export async function listTicketsHandler(req: Request, res: Response): Promise<void> {
  const query = kdsTicketsQuerySchema.parse(req.query);
  success(res, await listTickets({ storeId: query.storeId, statuses: query.status }));
}

export async function getKdsConfigHandler(req: Request, res: Response): Promise<void> {
  const query = kdsConfigQuerySchema.parse(req.query);
  success(res, await getKdsConfig({ storeId: query.storeId }));
}
