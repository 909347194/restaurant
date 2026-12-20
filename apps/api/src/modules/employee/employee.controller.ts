/** employee controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { getContext } from "../../core/context/als.js";
import { page, success } from "../../core/response/index.js";
import {
  createEmployeeSchema,
  listEmployeesQuerySchema,
  payrollRosterQuerySchema,
  resetPasswordSchema,
  setEmployeePermissionsSchema,
  setFundPinSchema,
  updateEmployeeSchema,
} from "./employee.schema.js";
import {
  cancelEmployee,
  createEmployee,
  disableEmployee,
  enableEmployee,
  getEmployee,
  getEmployeePermissions,
  getMyProfile,
  getPayrollRoster,
  listEmployees,
  resetEmployeePassword,
  setEmployeePermissions,
  setFundPin,
  updateEmployee,
} from "./employee.service.js";

function currentEmployeeId(): string {
  const { userId } = getContext();
  if (!userId) throw new Error("缺少登录上下文：employee 路由必须挂在 authenticate 之后");
  return userId;
}

export async function createEmployeeHandler(req: Request, res: Response): Promise<void> {
  const input = createEmployeeSchema.parse(req.body);
  const profile = await createEmployee(input, currentEmployeeId());
  success(res, profile, 201);
}

export async function listEmployeesHandler(req: Request, res: Response): Promise<void> {
  const query = listEmployeesQuerySchema.parse(req.query);
  const { list, total } = await listEmployees(query);
  page(res, list, total);
}

export async function getEmployeeHandler(req: Request, res: Response): Promise<void> {
  const profile = await getEmployee(String(req.params.id));
  success(res, profile);
}

/**
 * 我的档案：员工 id 只取登录上下文，不接受任何入参——
 * 路由形如 GET /employees/me，无法通过改参数看别人的档案。
 */
export async function getMyProfileHandler(_req: Request, res: Response): Promise<void> {
  success(res, await getMyProfile(currentEmployeeId()));
}

/** 发薪名册（财务/超管只读）：门店范围在 service 里按 resolveStoreScope 收口 */
export async function getPayrollRosterHandler(req: Request, res: Response): Promise<void> {
  const query = payrollRosterQuerySchema.parse(req.query);
  success(res, await getPayrollRoster(query));
}

export async function updateEmployeeHandler(req: Request, res: Response): Promise<void> {
  const input = updateEmployeeSchema.parse(req.body);
  // 传操作人：service 用它拦「移除自己的超管角色 / 改自己的权限例外」这类自锁操作
  const profile = await updateEmployee(String(req.params.id), input, currentEmployeeId());
  success(res, profile);
}

/** 员工权限明细：角色基线 + 账号例外 + 合并后的生效集合 */
export async function getEmployeePermissionsHandler(req: Request, res: Response): Promise<void> {
  success(res, await getEmployeePermissions(String(req.params.id)));
}

/** 覆盖式保存账号级权限例外（独立「权限」弹窗） */
export async function setEmployeePermissionsHandler(req: Request, res: Response): Promise<void> {
  const input = setEmployeePermissionsSchema.parse(req.body);
  const result = await setEmployeePermissions(String(req.params.id), input, currentEmployeeId());
  success(res, result);
}

export async function disableEmployeeHandler(req: Request, res: Response): Promise<void> {
  const profile = await disableEmployee(String(req.params.id), currentEmployeeId());
  success(res, profile);
}

export async function enableEmployeeHandler(req: Request, res: Response): Promise<void> {
  const profile = await enableEmployee(String(req.params.id));
  success(res, profile);
}

export async function cancelEmployeeHandler(req: Request, res: Response): Promise<void> {
  const profile = await cancelEmployee(String(req.params.id), currentEmployeeId());
  success(res, profile);
}

export async function resetEmployeePasswordHandler(req: Request, res: Response): Promise<void> {
  const input = resetPasswordSchema.parse(req.body);
  const profile = await resetEmployeePassword(String(req.params.id), input.newPassword);
  success(res, profile);
}

/** 超管为员工设置/重置资金复核 PIN（不回显 PIN 或哈希） */
export async function setFundPinHandler(req: Request, res: Response): Promise<void> {
  const input = setFundPinSchema.parse(req.body);
  await setFundPin(String(req.params.id), input.pin);
  success(res, { employeeId: String(req.params.id), updated: true });
}
