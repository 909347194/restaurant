/**
 * payroll route：前缀 /api/v1/payroll。
 * - GET /me：登录即可，只返回当前登录者本人的工资条（无 month = 最近有工资单的月）；
 *   管理端「全员薪资」走已有的 /finance/payroll（payroll:read），员工端不提供任何按人查的口子。
 */
import { Router } from "express";
import { authenticate, requirePasswordChanged } from "../auth/auth.middleware.js";
import { getMyPayrollHandler } from "./payroll.controller.js";

export const payrollRouter: Router = Router();
payrollRouter.use(authenticate, requirePasswordChanged);
payrollRouter.get("/me", getMyPayrollHandler);
