/**
 * employee route：只做路径映射（route 与 controller 分离）。
 * 整个模块仅超级管理员可访问：员工档案含薪资、工资卡等敏感信息，且账户的创建/停用/注销属超管职责。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
// 直连中间件文件而非 index：避免 employee.index ↔ auth.index 的门面循环依赖
import {
  authenticate,
  requirePasswordChanged,
  requirePermission,
} from "../auth/auth.middleware.js";
import {
  cancelEmployeeHandler,
  createEmployeeHandler,
  disableEmployeeHandler,
  enableEmployeeHandler,
  getEmployeeHandler,
  getEmployeePermissionsHandler,
  listEmployeesHandler,
  resetEmployeePasswordHandler,
  setEmployeePermissionsHandler,
  setFundPinHandler,
  updateEmployeeHandler,
} from "./employee.controller.js";

export const employeeRouter: Router = Router();

employeeRouter.use(
  authenticate,
  requirePasswordChanged,
  requirePermission(PERMISSIONS.EMPLOYEE_MANAGE),
);

employeeRouter.post("/", createEmployeeHandler);
employeeRouter.get("/", listEmployeesHandler);
employeeRouter.get("/:id", getEmployeeHandler);
employeeRouter.get("/:id/permissions", getEmployeePermissionsHandler);
employeeRouter.put("/:id/permissions", setEmployeePermissionsHandler);
employeeRouter.patch("/:id", updateEmployeeHandler);
employeeRouter.post("/:id/disable", disableEmployeeHandler);
employeeRouter.post("/:id/enable", enableEmployeeHandler);
employeeRouter.post("/:id/cancel", cancelEmployeeHandler);
employeeRouter.post("/:id/reset-password", resetEmployeePasswordHandler);
employeeRouter.post("/:id/fund-pin", setFundPinHandler);
