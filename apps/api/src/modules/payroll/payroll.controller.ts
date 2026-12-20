/** payroll controller：校验入参、调 service、组织响应（本人视角，不接收员工参数）。 */
import type { Request, Response } from "express";
import { myPayrollQuerySchema } from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import { getMyPayroll } from "./payroll.service.js";

export async function getMyPayrollHandler(req: Request, res: Response): Promise<void> {
  const query = myPayrollQuerySchema.parse(req.query);
  success(res, await getMyPayroll(query));
}
