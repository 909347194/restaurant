/**
 * employee route：只做路径映射（route 与 controller 分离）。
 *
 * 权限分层（见 docs/design/2026-12-20-员工隐私字段与访问控制.md）：
 * - 全路由过 authenticate + requirePasswordChanged（必须登录且已改密）；
 * - GET /me：任何登录员工都能看「自己的」完整档案（零参数，从令牌取 id）；
 * - GET /payroll-roster：财务/超管只读，凭 payroll:read（财务看薪资走的就是这个权限），
 *   门店数据范围在 service 内用 resolveStoreScope 收口；
 * - 其余管理端点逐个挂 employee:manage（超级管理员）——员工档案含隐私明文，只有超管详情可见。
 *
 * 顺序注意：/me 与 /payroll-roster 必须声明在 /:id 之前，否则会被动态段吞掉。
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
  getMyProfileHandler,
  getPayrollRosterHandler,
  listEmployeesHandler,
  resetEmployeePasswordHandler,
  setEmployeePermissionsHandler,
  setFundPinHandler,
  updateEmployeeHandler,
} from "./employee.controller.js";

export const employeeRouter: Router = Router();

employeeRouter.use(authenticate, requirePasswordChanged);

const requireEmployeeManage = requirePermission(PERMISSIONS.EMPLOYEE_MANAGE);
const requirePayrollRead = requirePermission(PERMISSIONS.PAYROLL_READ);

// 本人视图与财务只读视图（静态路径，必须在 /:id 之前注册）
employeeRouter.get("/me", getMyProfileHandler);
employeeRouter.get("/payroll-roster", requirePayrollRead, getPayrollRosterHandler);

// 以下均仅超级管理员（employee:manage）
employeeRouter.post("/", requireEmployeeManage, createEmployeeHandler);
employeeRouter.get("/", requireEmployeeManage, listEmployeesHandler);
employeeRouter.get("/:id", requireEmployeeManage, getEmployeeHandler);
employeeRouter.get("/:id/permissions", requireEmployeeManage, getEmployeePermissionsHandler);
employeeRouter.put("/:id/permissions", requireEmployeeManage, setEmployeePermissionsHandler);
employeeRouter.patch("/:id", requireEmployeeManage, updateEmployeeHandler);
employeeRouter.post("/:id/disable", requireEmployeeManage, disableEmployeeHandler);
employeeRouter.post("/:id/enable", requireEmployeeManage, enableEmployeeHandler);
employeeRouter.post("/:id/cancel", requireEmployeeManage, cancelEmployeeHandler);
employeeRouter.post("/:id/reset-password", requireEmployeeManage, resetEmployeePasswordHandler);
employeeRouter.post("/:id/fund-pin", requireEmployeeManage, setFundPinHandler);
