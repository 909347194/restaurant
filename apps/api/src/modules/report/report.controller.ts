/** report controller：校验入参、调 service、组织响应；无 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { fundsDailyQuerySchema, salesReportQuerySchema } from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import { getFundsDaily, getSalesReport } from "./report.service.js";

export async function getSalesReportHandler(req: Request, res: Response): Promise<void> {
  const query = salesReportQuerySchema.parse(req.query);
  success(res, await getSalesReport(query));
}

export async function getFundsDailyHandler(req: Request, res: Response): Promise<void> {
  const query = fundsDailyQuerySchema.parse(req.query);
  success(res, await getFundsDaily(query));
}
