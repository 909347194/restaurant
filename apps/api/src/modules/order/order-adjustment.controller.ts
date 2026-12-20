/** 售后调整 controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { page, success } from "../../core/response/index.js";
import {
  createOrderAdjustmentSchema,
  dailyAdjustmentSummaryQuerySchema,
  listOrderAdjustmentsQuerySchema,
} from "./order-adjustment.schema.js";
import {
  createOrderAdjustment,
  getDailyAdjustmentSummary,
  listOrderAdjustments,
} from "./order-adjustment.service.js";

export async function createOrderAdjustmentHandler(req: Request, res: Response): Promise<void> {
  success(res, await createOrderAdjustment(createOrderAdjustmentSchema.parse(req.body)), 201);
}

export async function listOrderAdjustmentsHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listOrderAdjustments(listOrderAdjustmentsQuerySchema.parse(req.query));
  page(res, list, total);
}

export async function dailyAdjustmentSummaryHandler(req: Request, res: Response): Promise<void> {
  const { storeId } = dailyAdjustmentSummaryQuerySchema.parse(req.query);
  success(res, await getDailyAdjustmentSummary(storeId));
}
