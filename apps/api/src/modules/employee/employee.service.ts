/**
 * employee 业务逻辑：员工档案 + 账户生命周期（创建 / 停用 / 启用 / 注销 / 重置密码 / 本人改密）。
 * 规则：工号由系统生成 11 位唯一；手机号唯一；注销为终态；停用/注销/重置密码后令牌立即失效。
 */
import {
  ERROR_CODES,
  FUND_REVIEW_ROLES,
  ROLE_CODES,
  isHqRole,
  isStoreRole,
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
import { orgUnitRepo, storeRepo } from "../store/store.repo.js";
import { employeeRepo, type EmployeePatch } from "./employee.repo.js";
import type { EmployeeRow } from "./employee.table.js";

/**
 * 校验员工角色线与归属合法性——这是总部/门店分层的写入口防线：
 * - 总部职能线（超管/财务）与门店职能线角色不能混配，权限口径不叠加成歧义；
 * - 总部职能不绑定具体门店/组织节点（财务可选门店白名单只读；超管全店）；
 * - 门店职能必须归属具体门店（storeId）或门店所在组织节点（orgUnitId，兼容区域/业态挂点），不能悬空；
 * - orgUnitId 须存在、未停用且不能是总部根；
 * - storeId 须存在且未停用；与 orgUnitId 同时填时，门店必须落在该组织节点子树内。
 */
async function validateOrgAssignment(
  roles: readonly RoleCode[],
  storeId: string | null | undefined,
  orgUnitId: string | null | undefined,
): Promise<void> {
  const hasHq = roles.some((r) => isHqRole(r));
  const hasStore = roles.some((r) => isStoreRole(r));
  if (hasHq && hasStore) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "总部职能角色与门店职能角色不能同时分配，请分开建档",
      400,
    );
  }
  if (hasHq) {
    if (storeId || orgUnitId) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        "总部职能员工不绑定具体门店或组织节点；财务如需限制范围请使用指定门店白名单",
        400,
      );
    }
    return;
  }
  if (!storeId && !orgUnitId) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "门店职能员工必须归属具体门店",
      400,
    );
  }
  let store: Awaited<ReturnType<typeof storeRepo.findById>> = null;
  if (storeId) {
    store = await storeRepo.findById(storeId);
    if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
    if (store.status !== "ACTIVE") {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "门店已停用，不可分配员工", 400);
    }
  }
  if (orgUnitId) {
    const unit = await orgUnitRepo.findById(orgUnitId);
    if (!unit) throw new BusinessError(ERROR_CODES.NOT_FOUND, "组织节点不存在", 404);
    if (unit.type === "HQ") {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "总部节点不能作为员工归属", 400);
    }
    if (unit.status !== "ACTIVE") {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "组织节点已停用", 400);
    }
  }
  if (store && orgUnitId) {
    const subtree = await orgUnitRepo.descendantIds(orgUnitId);
    if (!subtree.includes(store.orgUnitId)) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        "所属门店不在所选组织节点的范围内",
        400,
      );
    }
  }
}

/**
 * 校验总部职能门店白名单——财务「指定门店范围」的写入口防线：
 * - 只有含 FINANCE 角色才允许配置（超管始终全店，无需白名单；门店职能线按组织归属）；
 * - 与 storeId / orgUnitId 互斥，避免「既挂烤肉业态又白名单指火锅店」这类矛盾配置；
 * - 每个门店 ID 须真实存在，杜绝脏范围。
 * 传空数组 / 不传表示清除白名单（回到全店只读），无需校验角色。
 */
async function validateScopeStoreIds(
  scopeStoreIds: string[] | null | undefined,
  roles: readonly RoleCode[] | null | undefined,
  storeId: string | null | undefined,
  orgUnitId: string | null | undefined,
): Promise<{
  scopeStoreIds: string[];
  storeId: string | null | undefined;
  orgUnitId: string | null | undefined;
}> {
  const ids = scopeStoreIds ?? [];
  // 去重并保持顺序
  const unique = [...new Set(ids)];
  if (unique.length === 0) return { scopeStoreIds: [], storeId, orgUnitId };

  if (!roles?.includes(ROLE_CODES.FINANCE) || roles.includes(ROLE_CODES.SUPER_ADMIN)) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "仅财务角色可配置指定门店范围",
      400,
    );
  }
  if (storeId || orgUnitId) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "指定门店范围与门店/组织归属互斥，请先清空归属",
      400,
    );
  }
  const found = await storeRepo.listByIds(unique);
  if (found.length !== unique.length) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "指定门店范围含不存在的门店", 400);
  }
  return { scopeStoreIds: unique, storeId, orgUnitId };
}

function toProfile(row: EmployeeRow): EmployeeProfile {
  return {
    id: row.id,
    employeeNo: row.employeeNo,
    name: row.name,
    phone: row.phone,
    gender: row.gender as Gender,
    roles: row.roles as RoleCode[],
    storeId: row.storeId,
    orgUnitId: row.orgUnitId ?? null,
    scopeStoreIds: row.scopeStoreIds ?? [],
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
    orgUnitId: row.orgUnitId ?? null,
    scopeStoreIds: row.scopeStoreIds ?? [],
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
  await validateOrgAssignment(input.roles, input.storeId, input.orgUnitId);
  const scope = await validateScopeStoreIds(input.scopeStoreIds, input.roles, input.storeId, input.orgUnitId);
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
      orgUnitId: input.orgUnitId ?? null,
      scopeStoreIds: scope.scopeStoreIds,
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
  if (input.orgUnitId !== undefined) patch.orgUnitId = input.orgUnitId;
  if (input.scopeStoreIds !== undefined) patch.scopeStoreIds = input.scopeStoreIds;
  if (input.hireDate !== undefined) patch.hireDate = input.hireDate;
  if (input.monthlySalary !== undefined) patch.monthlySalary = String(input.monthlySalary);
  if (input.bankCardNo !== undefined) patch.bankCardNo = encryptField(input.bankCardNo);
  if (input.bankName !== undefined) patch.bankName = input.bankName;
  if (input.remark !== undefined) patch.remark = input.remark;

  if (
    row.status === "CANCELLED" &&
    (input.roles !== undefined ||
      input.storeId !== undefined ||
      input.orgUnitId !== undefined ||
      input.scopeStoreIds !== undefined)
  ) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "已注销员工不可再调整角色或归属", 400);
  }

  if (input.roles !== undefined || input.storeId !== undefined || input.orgUnitId !== undefined) {
    const nextRoles = input.roles ?? (row.roles as RoleCode[]);
    const nextStoreId = input.storeId !== undefined ? input.storeId : row.storeId;
    const nextOrgUnitId = input.orgUnitId !== undefined ? input.orgUnitId : row.orgUnitId;
    await validateOrgAssignment(nextRoles, nextStoreId, nextOrgUnitId);
  }

  // 白名单最终态校验：取「改后」的角色与归属合并判断，避免分次修改留下矛盾配置
  // （如先给财务配白名单、再给同一人挂上组织节点）。
  if (
    input.scopeStoreIds !== undefined ||
    input.roles !== undefined ||
    input.storeId !== undefined ||
    input.orgUnitId !== undefined
  ) {
    const nextRoles = input.roles ?? (row.roles as RoleCode[]);
    const nextStoreId = input.storeId !== undefined ? input.storeId : row.storeId;
    const nextOrgUnitId = input.orgUnitId !== undefined ? input.orgUnitId : row.orgUnitId;
    const nextScopeStoreIds =
      input.scopeStoreIds !== undefined ? input.scopeStoreIds : (row.scopeStoreIds ?? []);
    await validateScopeStoreIds(nextScopeStoreIds, nextRoles, nextStoreId, nextOrgUnitId);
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

/** 超管为员工设置/重置资金复核 PIN（独立 scrypt 哈希，与登录密码隔离） */
export async function setFundPin(employeeId: string, pin: string): Promise<void> {
  const row = await getRowOrThrow(employeeId);
  if (row.status === "CANCELLED") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "已注销员工不可设置复核 PIN", 400);
  }
  await employeeRepo.updateById(employeeId, { fundPinHash: await hashPassword(pin) });
}

export interface FundReviewResult {
  approverId: string;
  approverName: string;
}

/**
 * 资金复核校验：退款/免单交易调用。
 * - 复核人须存在、在职、工号匹配；
 * - 角色须在 FUND_REVIEW_ROLES（经理/店长/财务/超管）；
 * - 不能与操作人同一人（双人原则）；
 * - PIN 已设置且校验通过。
 * 任一不满足抛 403，不暴露具体是工号错还是 PIN 错（防枚举）。
 */
export async function verifyFundReview(
  employeeNo: string,
  pin: string,
  operatorId: string,
): Promise<FundReviewResult> {
  const reviewError = (): BusinessError =>
    new BusinessError(ERROR_CODES.FORBIDDEN, "资金复核未通过：请确认复核人工号与 PIN", 403);

  const row = await employeeRepo.findByEmployeeNo(employeeNo);
  if (!row || row.status !== "ACTIVE") throw reviewError();
  if (row.id === operatorId) throw reviewError();
  const roles = row.roles as RoleCode[];
  if (!roles.some((r) => (FUND_REVIEW_ROLES as readonly RoleCode[]).includes(r))) throw reviewError();
  if (!row.fundPinHash || !(await verifyPassword(pin, row.fundPinHash))) throw reviewError();
  return { approverId: row.id, approverName: row.name };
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
