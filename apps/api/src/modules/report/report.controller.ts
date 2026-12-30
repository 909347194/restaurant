/** report controller：校验入参、调 service、组织响应；无 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import {
  costReportQuerySchema,
  fundsDailyDetailsQuerySchema,
  fundsDailyQuerySchema,
  hqRiskSummaryQuerySchema,
  overviewDailyTrendQuerySchema,
  overviewQuerySchema,
  salesByHourQuerySchema,
  salesReportQuerySchema,
} from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import {
  getCostReport,
  getFundsDaily,
  getFundsDailyDetails,
  getHqRiskSummary,
  getOverviewDailyTrend,
  getOverviewReport,
  getSalesByHour,
  getSalesReport,
} from "./report.service.js";

export async function getSalesReportHandler(req: Request, res: Response): Promise<void> {
  const query = salesReportQuerySchema.parse(req.query);
  success(res, await getSalesReport(query));
}

export async function getFundsDailyHandler(req: Request, res: Response): Promise<void> {
  const query = fundsDailyQuerySchema.parse(req.query);
  success(res, await getFundsDaily(query));
}

export async function getFundsDailyDetailsHandler(req: Request, res: Response): Promise<void> {
  const query = fundsDailyDetailsQuerySchema.parse(req.query);
  success(res, await getFundsDailyDetails(query));
}

/** 成本分析：店外管理端只读，食材成本来自库存流水的业务事件事实。 */
export async function getCostReportHandler(req: Request, res: Response): Promise<void> {
  const query = costReportQuerySchema.parse(req.query);
  success(res, await getCostReport(query));
}

export async function getOverviewReportHandler(req: Request, res: Response): Promise<void> {
  success(res, await getOverviewReport(overviewQuerySchema.parse(req.query)));
}

export async function getOverviewDailyTrendHandler(req: Request, res: Response): Promise<void> {
  success(res, await getOverviewDailyTrend(overviewDailyTrendQuerySchema.parse(req.query)));
}

export async function getSalesByHourHandler(req: Request, res: Response): Promise<void> {
  success(res, await getSalesByHour(salesByHourQuerySchema.parse(req.query)));
}

export async function getHqRiskSummaryHandler(req: Request, res: Response): Promise<void> {
  success(res, await getHqRiskSummary(hqRiskSummaryQuerySchema.parse(req.query)));
}
