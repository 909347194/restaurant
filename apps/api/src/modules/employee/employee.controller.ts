/** employee controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { getContext } from "../../core/context/als.js";
import { page, success } from "../../core/response/index.js";
import {
  createEmployeeSchema,
  listEmployeesQuerySchema,
  resetPasswordSchema,
  setFundPinSchema,
  updateEmployeeSchema,
} from "./employee.schema.js";
import {
  cancelEmployee,
  createEmployee,
  disableEmployee,
  enableEmployee,
  getEmployee,
  listEmployees,
  resetEmployeePassword,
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

export async function updateEmployeeHandler(req: Request, res: Response): Promise<void> {
  const input = updateEmployeeSchema.parse(req.body);
  const profile = await updateEmployee(String(req.params.id), input);
  success(res, profile);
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
