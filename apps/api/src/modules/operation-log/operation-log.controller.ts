/** operation-log controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { page, success } from "../../core/response/index.js";
import { listOperationLogsQuerySchema, recordStoreSwitchSchema } from "./operation-log.schema.js";
import { listOperationLogs, recordStoreSwitch } from "./operation-log.service.js";

export async function listOperationLogsHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listOperationLogs(listOperationLogsQuerySchema.parse(req.query));
  page(res, list, total);
}

export async function recordStoreSwitchHandler(req: Request, res: Response): Promise<void> {
  await recordStoreSwitch(recordStoreSwitchSchema.parse(req.body));
  success(res, { recorded: true });
}
