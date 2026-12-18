/**
 * employee 业务逻辑：员工档案 + 账户生命周期（创建 / 停用 / 启用 / 注销 / 重置密码 / 本人改密）。
 * 规则：工号由系统生成 11 位唯一；手机号唯一；注销为终态；停用/注销/重置密码后令牌立即失效。
 */
import {
  ERROR_CODES,
  type AuthUser,
  type ChangePasswordInput,
  type CreateEmployeeInput,
  type EmployeeProfile,
  type EmployeeStatus,
  type Gender,
  type ListEmployeesQuery,
  type RoleCode,
  type UpdateEmployeeInput,
} from "@restaurant/shared";
import { hashPassword, verifyPassword } from "../../core/auth/password.js";
import { decryptField, encryptField } from "../../core/crypto/field-encryption.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { employeeRepo, type EmployeePatch } from "./employee.repo.js";
import type { EmployeeRow } from "./employee.table.js";

function toProfile(row: EmployeeRow): EmployeeProfile {
  return {
    id: row.id,
    employeeNo: row.employeeNo,
    name: row.name,
    phone: row.phone,
    gender: row.gender as Gender,
    roles: row.roles as RoleCode[],
    storeId: row.storeId,
    hireDate: row.hireDate,
    monthlySalary: Number(row.monthlySalary),
    bankCardNo: decryptField(row.bankCardNo),
    bankName: row.bankName,
    remark: row.remark,
    status: row.status as EmployeeStatus,
    mustChangePassword: row.mustChangePassword,
    leftDate: row.leftDate,
    createdAt: row.createdAt.toISOString(),
  };
}

function toAuthUser(row: EmployeeRow): AuthUser {
  return {
    id: row.id,
    employeeNo: row.employeeNo,
    name: row.name,
    phone: row.phone,
    roles: row.roles as RoleCode[],
    storeId: row.storeId,
    status: row.status as EmployeeStatus,
    mustChangePassword: row.mustChangePassword,
  };
}

/** Postgres 唯一约束冲突（23505）——drizzle 可能把原始错误包在 cause 里 */
function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

function todayDateString(): string {
  return new Date().toISOString().slice(0, 10);
}

async function getRowOrThrow(id: string): Promise<EmployeeRow> {
  const row = await employeeRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "员工不存在", 404);
  return row;
}

/** 创建员工账户（仅超管）：工号系统生成，初始密码首次登录后强制修改 */
export async function createEmployee(
  input: CreateEmployeeInput,
  operatorId: string,
): Promise<EmployeeProfile> {
  const employeeNo = await employeeRepo.nextEmployeeNo();
  const passwordHash = await hashPassword(input.initialPassword);
  try {
    const row = await employeeRepo.insert({
      employeeNo,
      name: input.name,
      phone: input.phone,
      passwordHash,
      gender: input.gender,
      roles: input.roles,
      storeId: input.storeId ?? null,
      hireDate: input.hireDate,
      monthlySalary: String(input.monthlySalary),
      bankCardNo: encryptField(input.bankCardNo ?? null),
      bankName: input.bankName ?? null,
      remark: input.remark ?? null,
      status: "ACTIVE",
      mustChangePassword: true,
      createdBy: operatorId,
    });
    return toProfile(row);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "手机号已被其他员工使用", 409);
    }
    throw err;
  }
}

export async function listEmployees(
  query: ListEmployeesQuery,
): Promise<{ list: EmployeeProfile[]; total: number }> {
  const { rows, total } = await employeeRepo.list(query);
  return { list: rows.map(toProfile), total };
}

export async function getEmployee(id: string): Promise<EmployeeProfile> {
  return toProfile(await getRowOrThrow(id));
}

/** 修改档案信息（工号/密码/状态不可经此修改） */
export async function updateEmployee(
  id: string,
  input: UpdateEmployeeInput,
): Promise<EmployeeProfile> {
  const row = await getRowOrThrow(id);
  const patch: EmployeePatch = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.phone !== undefined) patch.phone = input.phone;
  if (input.gender !== undefined) patch.gender = input.gender;
  if (input.roles !== undefined) patch.roles = input.roles;
  if (input.storeId !== undefined) patch.storeId = input.storeId;
  if (input.hireDate !== undefined) patch.hireDate = input.hireDate;
  if (input.monthlySalary !== undefined) patch.monthlySalary = String(input.monthlySalary);
  if (input.bankCardNo !== undefined) patch.bankCardNo = encryptField(input.bankCardNo);
  if (input.bankName !== undefined) patch.bankName = input.bankName;
  if (input.remark !== undefined) patch.remark = input.remark;

  if (row.status === "CANCELLED" && (input.roles !== undefined || input.storeId !== undefined)) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "已注销员工不可再调整角色或门店", 400);
  }

  try {
    const updated = await employeeRepo.updateById(id, patch);
    if (!updated) throw new BusinessError(ERROR_CODES.NOT_FOUND, "员工不存在", 404);
    return toProfile(updated);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "手机号已被其他员工使用", 409);
    }
    throw err;
  }
}

/** 停用：禁止登录并踢掉现有会话；不可停用自己；已注销不可停用 */
export async function disableEmployee(id: string, operatorId: string): Promise<EmployeeProfile> {
  const row = await getRowOrThrow(id);
  if (row.id === operatorId) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "不能停用当前登录的账户", 400);
  }
  if (row.status === "CANCELLED") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "已注销的员工不可停用", 400);
  }
  if (row.status === "DISABLED") return toProfile(row);
  const updated = await employeeRepo.updateById(id, {
    status: "DISABLED",
    tokenVersion: row.tokenVersion + 1,
  });
  return toProfile(updated ?? row);
}

/** 启用：仅停用状态可恢复；已注销为终态不可恢复 */
export async function enableEmployee(id: string): Promise<EmployeeProfile> {
  const row = await getRowOrThrow(id);
  if (row.status === "CANCELLED") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "已注销的员工不可恢复", 400);
  }
  if (row.status === "ACTIVE") return toProfile(row);
  const updated = await employeeRepo.updateById(id, { status: "ACTIVE" });
  return toProfile(updated ?? row);
}

/** 注销（离职）：终态不可恢复；记录离职日期；踢掉现有会话；不可注销自己 */
export async function cancelEmployee(id: string, operatorId: string): Promise<EmployeeProfile> {
  const row = await getRowOrThrow(id);
  if (row.id === operatorId) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "不能注销当前登录的账户", 400);
  }
  if (row.status === "CANCELLED") return toProfile(row);
  const updated = await employeeRepo.updateById(id, {
    status: "CANCELLED",
    leftDate: todayDateString(),
    tokenVersion: row.tokenVersion + 1,
  });
  return toProfile(updated ?? row);
}

/** 超管重置他人密码：置为强制改密并踢掉现有会话 */
export async function resetEmployeePassword(
  id: string,
  newPassword: string,
): Promise<EmployeeProfile> {
  const row = await getRowOrThrow(id);
  const passwordHash = await hashPassword(newPassword);
  const updated = await employeeRepo.updateById(id, {
    passwordHash,
    mustChangePassword: true,
    tokenVersion: row.tokenVersion + 1,
  });
  return toProfile(updated ?? row);
}

/** 本人修改密码：校验原密码；成功后不再要求改密（当前会话保持有效） */
export async function changeOwnPassword(
  employeeId: string,
  input: ChangePasswordInput,
): Promise<void> {
  const row = await getRowOrThrow(employeeId);
  const ok = await verifyPassword(input.oldPassword, row.passwordHash);
  if (!ok) throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "原密码不正确", 400);
  if (input.oldPassword === input.newPassword) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "新密码不能与原密码相同", 400);
  }
  const passwordHash = await hashPassword(input.newPassword);
  await employeeRepo.updateById(employeeId, { passwordHash, mustChangePassword: false });
}

/** 供 auth 模块经门面调用：登录时按工号取账户（含密码哈希） */
export function findAccountForLogin(employeeNo: string): Promise<EmployeeRow | null> {
  return employeeRepo.findByEmployeeNo(employeeNo);
}

/** 供 auth 模块经门面调用：按主键取认证所需状态（状态 / 令牌版本 / 身份信息） */
export async function getAuthState(
  employeeId: string,
): Promise<{ status: EmployeeStatus; tokenVersion: number; authUser: AuthUser } | null> {
  const row = await employeeRepo.findById(employeeId);
  if (!row) return null;
  return {
    status: row.status as EmployeeStatus,
    tokenVersion: row.tokenVersion,
    authUser: toAuthUser(row),
  };
}
