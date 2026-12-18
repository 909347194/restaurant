/** report route：独立前缀 /api/v1/reports；财务与超管只读，其余角色 403。 */
import { Router } from "express";
import { ROLE_CODES } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requireRoles } from "../auth/auth.middleware.js";
import { getSalesReportHandler } from "./report.controller.js";

export const reportRouter: Router = Router();
reportRouter.use(
  authenticate,
  requirePasswordChanged,
  requireRoles(ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN),
);

reportRouter.get("/sales", getSalesReportHandler);
