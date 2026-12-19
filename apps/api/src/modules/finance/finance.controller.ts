/** finance controller：校验入参、调 service、组织响应；无 try-catch（全局中间件兜底）。 */
import type { Request, Response } from "express";
import { payrollQuerySchema } from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import { getPayrollReport } from "./finance.service.js";

export async function getPayrollReportHandler(req: Request, res: Response): Promise<void> {
  const query = payrollQuerySchema.parse(req.query);
  success(res, await getPayrollReport(query));
}
