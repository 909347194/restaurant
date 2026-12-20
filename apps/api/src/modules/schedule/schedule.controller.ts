/** schedule controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { success } from "../../core/response/index.js";
import {
  myScheduleQuerySchema,
  scheduleBatchUpsertSchema,
  storeScheduleQuerySchema,
} from "@restaurant/shared";
import { batchUpsertSchedules, getMySchedule, getStoreSchedule } from "./schedule.service.js";

export async function getMyScheduleHandler(req: Request, res: Response): Promise<void> {
  const query = myScheduleQuerySchema.parse(req.query);
  success(res, await getMySchedule(query));
}

export async function getStoreScheduleHandler(req: Request, res: Response): Promise<void> {
  const query = storeScheduleQuerySchema.parse(req.query);
  success(res, await getStoreSchedule(query));
}

export async function batchUpsertSchedulesHandler(req: Request, res: Response): Promise<void> {
  const input = scheduleBatchUpsertSchema.parse(req.body);
  success(res, await batchUpsertSchedules(input));
}
