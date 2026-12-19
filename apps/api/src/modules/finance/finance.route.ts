/**
 * finance route：独立前缀 /api/v1/finance。
 * 薪资属敏感财务数据，仅财务与超管只读（店长职能线不开放）。
 */
import { Router } from "express";
import { ROLE_CODES } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requireRoles } from "../auth/auth.middleware.js";
import { getPayrollReportHandler } from "./finance.controller.js";

export const financeRouter: Router = Router();
financeRouter.use(
  authenticate,
  requirePasswordChanged,
  requireRoles(ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN),
);

financeRouter.get("/payroll", getPayrollReportHandler);
