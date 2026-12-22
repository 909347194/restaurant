/**
 * employee 业务逻辑：员工档案 + 账户生命周期（创建 / 停用 / 启用 / 注销 / 重置密码 / 本人改密）。
 * 规则：工号由系统生成 11 位唯一；手机号唯一；注销为终态；停用/注销/重置密码后令牌立即失效。
 *
 * 隐私字段访问控制（三重视图，见 docs/design/2026-12-20-员工隐私字段与访问控制.md）：
 * - 超管列表 listEmployees → EmployeeListItem：只回脱敏摘要（*Masked），无任何明文隐私键；
 * - 超管详情 getEmployee → EmployeeProfile：明文（经 employee:manage 路由守卫）；
 * - 本人 getMyProfile → MyProfile：零参数只看自己（不含 remark / 权限例外 / 改密状态）；
 * - 财务/超管 getPayrollRoster → PayrollRosterItem[]：按 resolveStoreScope 门店范围只读明文。
 * 所有写操作留审计日志（EMPLOYEE_CHANGE），且只记字段名，绝不把隐私值写进日志。
 */
import {
  ALL_PERMISSIONS,
  ERROR_CODES,
  FUND_REVIEW_ROLES,
  NON_DELEGABLE_PERMISSIONS,
  ROLE_CODES,
  isHqRole,
  isStoreRole,
  maskBankCardNo,
  maskIdCardNo,
  maskNullable,
  maskPhone,
  maskWechat,
  type AuthUser,
  type ChangePasswordInput,
  type CreateEmployeeInput,
  type EmployeeListItem,
  type EmployeePermissions,
  type EmployeeProfile,
  type EmployeeStatus,
  type Gender,
  type ListEmployeesQuery,
  type MyProfile,
  type PayrollRosterItem,
  type PayrollRosterQuery,
  type PermissionCode,
  type RoleCode,
  type SetEmployeePermissionsInput,
  type UpdateEmployeeInput,
} from "@restaurant/shared";
import { hashPassword, verifyPassword } from "../../core/auth/password.js";
import { getContext } from "../../core/context/als.js";
import { decryptField, encryptField } from "../../core/crypto/field-encryption.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { recordOperationLog } from "../operation-log/operation-log.recorder.js";
import { loadPermissions } from "../rbac/rbac.service.js";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { orgUnitRepo, storeRepo } from "../store/store.repo.js";
import { employeeRepo, type EmployeePatch, type PayrollRosterRow } from "./employee.repo.js";
import type { EmployeeRow } from "./employee.table.js";

/** 无门店归属（总部）员工的分组名，与 /finance/payroll 报表口径一致 */
const UNASSIGNED_STORE_NAME = "总部 / 未分配";

/** 空串归一为 null：把「清空某个可选隐私字段」和「从未填写」落成同一个值 */
function normalizeOptional(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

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
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "门店职能员工必须归属具体门店", 400);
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
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "仅财务角色可配置指定门店范围", 400);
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
    wechat: row.wechat ?? null,
    email: row.email ?? null,
    idCardNo: decryptField(row.idCardNo),
    address: row.address ?? null,
    emergencyContactName: row.emergencyContactName ?? null,
    emergencyContactPhone: row.emergencyContactPhone ?? null,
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
    permissionGrants: (row.permissionGrants ?? []) as PermissionCode[],
    permissionRevokes: (row.permissionRevokes ?? []) as PermissionCode[],
  };
}

/**
 * 列表项：从完整档案「白名单挑字段 + 脱敏」，而不是从行里删字段——
 * 新增隐私列时默认不出现，漏删的风险落在「少给」而不是「多给」。
 * 断言型测试（employee-privacy.test.ts）会检查响应里没有任何明文隐私值。
 */
function toListItem(row: EmployeeRow): EmployeeListItem {
  const p = toProfile(row);
  return {
    id: p.id,
    employeeNo: p.employeeNo,
    name: p.name,
    phoneMasked: maskPhone(p.phone),
    wechatMasked: maskNullable(p.wechat, maskWechat),
    bankCardMasked: maskNullable(p.bankCardNo, maskBankCardNo),
    idCardMasked: maskNullable(p.idCardNo, maskIdCardNo),
    gender: p.gender,
    roles: p.roles,
    storeId: p.storeId,
    orgUnitId: p.orgUnitId,
    scopeStoreIds: p.scopeStoreIds,
    hireDate: p.hireDate,
    monthlySalary: p.monthlySalary,
    status: p.status,
    mustChangePassword: p.mustChangePassword,
    leftDate: p.leftDate,
    createdAt: p.createdAt,
    permissionGrants: p.permissionGrants,
    permissionRevokes: p.permissionRevokes,
  };
}

/** 我的档案：本人可见的完整明文；有意不含 remark（超管内部备注）、权限例外、改密状态 */
function toMyProfile(row: EmployeeRow): MyProfile {
  const p = toProfile(row);
  return {
    id: p.id,
    employeeNo: p.employeeNo,
    name: p.name,
    gender: p.gender,
    phone: p.phone,
    wechat: p.wechat,
    email: p.email,
    idCardNo: p.idCardNo,
    address: p.address,
    emergencyContactName: p.emergencyContactName,
    emergencyContactPhone: p.emergencyContactPhone,
    roles: p.roles,
    storeId: p.storeId,
    orgUnitId: p.orgUnitId,
    hireDate: p.hireDate,
    monthlySalary: p.monthlySalary,
    bankCardNo: p.bankCardNo,
    bankName: p.bankName,
    status: p.status,
    leftDate: p.leftDate,
    createdAt: p.createdAt,
  };
}

/** 发薪名册行：财务/超管只读明文（含发薪必需的银行卡/开户行/证件/联系方式） */
function toRosterItem(row: PayrollRosterRow): PayrollRosterItem {
  return {
    id: row.id,
    employeeNo: row.employeeNo,
    name: row.name,
    gender: row.gender as Gender,
    roles: row.roles as RoleCode[],
    storeId: row.storeId,
    storeName: row.storeName ?? UNASSIGNED_STORE_NAME,
    hireDate: row.hireDate,
    monthlySalary: Number(row.monthlySalary),
    bankName: row.bankName ?? null,
    bankCardNo: decryptField(row.bankCardNo),
    idCardNo: decryptField(row.idCardNo),
    phone: row.phone,
    wechat: row.wechat ?? null,
    email: row.email ?? null,
    address: row.address ?? null,
    emergencyContactName: row.emergencyContactName ?? null,
    emergencyContactPhone: row.emergencyContactPhone ?? null,
  };
}

/**
 * 员工档案变更审计（旁路：失败只告警，绝不影响业务写入）。
 * 约定：detail 只允许放字段名 / 角色 / 权限码 / 变更类型等元信息，
 * **严禁放手机号、微信号、邮箱、身份证号、住址、银行卡号、开户行、薪资等隐私值**——
 * 操作日志对超管（甚至更多角色）可读，把明文抄进 after 等于换个地方泄露。
 */
async function logEmployeeChange(
  target: Pick<EmployeeRow, "id" | "name" | "storeId">,
  detail: { change: string } & Record<string, unknown>,
): Promise<void> {
  try {
    const operatorId = getContext().userId;
    if (!operatorId) return;
    const operator = await employeeRepo.findById(operatorId);
    if (!operator) return;
    const { change, ...rest } = detail;
    await recordOperationLog({
      storeId: target.storeId ?? null,
      action: "EMPLOYEE_CHANGE",
      targetType: "EMPLOYEE",
      targetId: target.id,
      targetLabel: target.name,
      after: { change, ...rest },
      reason: null,
      operatorId: operator.id,
      operatorName: operator.name,
    });
  } catch (err) {
    pinoLogger.warn({ err }, "employee change audit log failed; change kept");
  }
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

/* ------------------------------ 账号级权限例外 ------------------------------ */

/** 去重 + 稳定排序：同一份配置无论提交顺序如何，落库与比对结果一致 */
function normalizePermissionCodes(codes: readonly string[] | null | undefined): string[] {
  return [...new Set(codes ?? [])].sort();
}

function sameCodeSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((code) => set.has(code));
}

/**
 * 校验账号级权限例外——这是「按人配权限」的唯一写入口防线：
 * - 权限码必须在 ALL_PERMISSIONS 内（防脏数据进入鉴权配置）；
 * - 同一码不能既授予又收回（语义矛盾）；
 * - employee:manage 不可作为例外授予（能管成员 = 能建超管账号 = 完全提权）；
 * - 超管角色不配置例外（全量角色，例外只会造成误配）。
 */
function validatePermissionOverrides(input: {
  roles: readonly RoleCode[];
  grants?: readonly string[] | null;
  revokes?: readonly string[] | null;
}): { grants: string[]; revokes: string[] } {
  const grants = normalizePermissionCodes(input.grants);
  const revokes = normalizePermissionCodes(input.revokes);
  const allowed = new Set<string>(ALL_PERMISSIONS);

  const unknown = [...grants, ...revokes].filter((code) => !allowed.has(code));
  if (unknown.length > 0) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      `存在无效权限码：${unknown.join(", ")}`,
      400,
    );
  }

  const overlap = grants.filter((code) => revokes.includes(code));
  if (overlap.length > 0) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      `同一权限码不能既授予又收回：${overlap.join(", ")}`,
      400,
    );
  }

  const nonDelegable = grants.filter((code) =>
    (NON_DELEGABLE_PERMISSIONS as readonly string[]).includes(code),
  );
  if (nonDelegable.length > 0) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "「员工管理」只能由超级管理员角色提供，不能作为账号例外授予",
      400,
    );
  }

  if (input.roles.includes(ROLE_CODES.SUPER_ADMIN) && (grants.length > 0 || revokes.length > 0)) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "超级管理员始终拥有全部权限，不支持账号级例外",
      400,
    );
  }

  return { grants, revokes };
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
  const scope = await validateScopeStoreIds(
    input.scopeStoreIds,
    input.roles,
    input.storeId,
    input.orgUnitId,
  );
  const overrides = validatePermissionOverrides({
    roles: input.roles,
    grants: input.permissionGrants,
    revokes: input.permissionRevokes,
  });
  const employeeNo = await employeeRepo.nextEmployeeNo();
  const passwordHash = await hashPassword(input.initialPassword);
  try {
    const row = await employeeRepo.insert({
      employeeNo,
      name: input.name,
      phone: input.phone,
      wechat: normalizeOptional(input.wechat),
      email: normalizeOptional(input.email),
      idCardNo: encryptField(normalizeOptional(input.idCardNo)),
      address: normalizeOptional(input.address),
      emergencyContactName: normalizeOptional(input.emergencyContactName),
      emergencyContactPhone: normalizeOptional(input.emergencyContactPhone),
      passwordHash,
      gender: input.gender,
      roles: input.roles,
      storeId: input.storeId ?? null,
      orgUnitId: input.orgUnitId ?? null,
      scopeStoreIds: scope.scopeStoreIds,
      permissionGrants: overrides.grants,
      permissionRevokes: overrides.revokes,
      hireDate: input.hireDate,
      monthlySalary: String(input.monthlySalary),
      bankCardNo: encryptField(normalizeOptional(input.bankCardNo)),
      bankName: normalizeOptional(input.bankName),
      remark: input.remark ?? null,
      status: "ACTIVE",
      mustChangePassword: true,
      createdBy: operatorId,
    });
    await logEmployeeChange(row, {
      change: "CREATE",
      employeeNo: row.employeeNo,
      roles: row.roles,
    });
    return toProfile(row);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "手机号已被其他员工使用", 409);
    }
    throw err;
  }
}

/** 员工列表（仅超管）：只回脱敏摘要，完整隐私信息走 getEmployee 详情 */
export async function listEmployees(
  query: ListEmployeesQuery,
): Promise<{ list: EmployeeListItem[]; total: number }> {
  const { rows, total } = await employeeRepo.list(query);
  return { list: rows.map(toListItem), total };
}

export async function getEmployee(id: string): Promise<EmployeeProfile> {
  return toProfile(await getRowOrThrow(id));
}

/** 我的档案：员工 id 只能由 controller 从登录上下文取，绝不接受入参（防越权看他人档案） */
export async function getMyProfile(employeeId: string): Promise<MyProfile> {
  return toMyProfile(await getRowOrThrow(employeeId));
}

/**
 * 发薪名册（财务只读权限 payroll:read + 门店数据范围）：
 * - 指定 storeId：须在数据范围内（越界 403），且只返回该店员工（不含总部未分配）；
 * - 未指定：返回数据范围内全部门店的在职员工 + 总部未分配员工（与 /finance/payroll 报表同口径）；
 * - 数据范围为空：返回空列表，不退化成查全店。
 */
export async function getPayrollRoster(query: PayrollRosterQuery): Promise<PayrollRosterItem[]> {
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  if (storeIds.length === 0) return [];
  const rows = await employeeRepo.listPayrollRoster({
    storeIds,
    includeUnassigned: !query.storeId,
    keyword: query.keyword?.trim() || undefined,
  });
  return rows.map(toRosterItem);
}

/**
 * 比对「入参 vs 库内现值」，返回真正发生变化的字段名（审计日志的 UPDATE 明细）。
 * 只返回字段名——值可能是手机号/银行卡号/身份证号，绝不能落进操作日志。
 * 加密字段先解密再比对明文（密文带随机 IV，直接比密文恒不相等）。
 */
function changedFieldNames(row: EmployeeRow, input: UpdateEmployeeInput): string[] {
  const changed: string[] = [];
  const diff = (field: string, next: unknown, prev: unknown): void => {
    if (next !== undefined && next !== prev) changed.push(field);
  };
  const diffSet = (
    field: string,
    next: readonly string[] | undefined,
    prev: readonly string[],
  ): void => {
    if (next !== undefined && !sameCodeSet([...new Set(next)].sort(), [...new Set(prev)].sort())) {
      changed.push(field);
    }
  };

  diff("name", input.name, row.name);
  diff("phone", input.phone, row.phone);
  diff("gender", input.gender, row.gender);
  diff(
    "wechat",
    input.wechat === undefined ? undefined : normalizeOptional(input.wechat),
    row.wechat ?? null,
  );
  diff(
    "email",
    input.email === undefined ? undefined : normalizeOptional(input.email),
    row.email ?? null,
  );
  diff(
    "idCardNo",
    input.idCardNo === undefined ? undefined : normalizeOptional(input.idCardNo),
    decryptField(row.idCardNo),
  );
  diff(
    "address",
    input.address === undefined ? undefined : normalizeOptional(input.address),
    row.address ?? null,
  );
  diff(
    "emergencyContactName",
    input.emergencyContactName === undefined
      ? undefined
      : normalizeOptional(input.emergencyContactName),
    row.emergencyContactName ?? null,
  );
  diff(
    "emergencyContactPhone",
    input.emergencyContactPhone === undefined
      ? undefined
      : normalizeOptional(input.emergencyContactPhone),
    row.emergencyContactPhone ?? null,
  );
  diffSet("roles", input.roles, row.roles);
  diff("storeId", input.storeId === undefined ? undefined : (input.storeId ?? null), row.storeId);
  diff(
    "orgUnitId",
    input.orgUnitId === undefined ? undefined : (input.orgUnitId ?? null),
    row.orgUnitId ?? null,
  );
  diffSet("scopeStoreIds", input.scopeStoreIds, row.scopeStoreIds ?? []);
  diff("hireDate", input.hireDate, row.hireDate);
  diff(
    "monthlySalary",
    input.monthlySalary === undefined ? undefined : input.monthlySalary,
    Number(row.monthlySalary),
  );
  diff(
    "bankCardNo",
    input.bankCardNo === undefined ? undefined : normalizeOptional(input.bankCardNo),
    decryptField(row.bankCardNo),
  );
  diff(
    "bankName",
    input.bankName === undefined ? undefined : normalizeOptional(input.bankName),
    row.bankName ?? null,
  );
  diff("remark", input.remark === undefined ? undefined : (input.remark ?? null), row.remark);
  diffSet("permissionGrants", input.permissionGrants, row.permissionGrants ?? []);
  diffSet("permissionRevokes", input.permissionRevokes, row.permissionRevokes ?? []);
  return changed;
}

/**
 * 修改档案信息（工号/密码/状态不可经此修改；状态走停用/启用/注销动作）。
 *
 * operatorId 用于「防自锁」：不允许把自己的超管角色移除、不允许改自己的权限例外——
 * 否则一次误操作就可能把唯一的超级管理员锁在门外，且无人能恢复。
 */
export async function updateEmployee(
  id: string,
  input: UpdateEmployeeInput,
  operatorId?: string,
): Promise<EmployeeProfile> {
  const row = await getRowOrThrow(id);
  const currentRoles = row.roles as RoleCode[];
  const isSelf = operatorId !== undefined && operatorId === row.id;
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
  if (input.wechat !== undefined) patch.wechat = normalizeOptional(input.wechat);
  if (input.email !== undefined) patch.email = normalizeOptional(input.email);
  if (input.idCardNo !== undefined) {
    patch.idCardNo = encryptField(normalizeOptional(input.idCardNo));
  }
  if (input.address !== undefined) patch.address = normalizeOptional(input.address);
  if (input.emergencyContactName !== undefined) {
    patch.emergencyContactName = normalizeOptional(input.emergencyContactName);
  }
  if (input.emergencyContactPhone !== undefined) {
    patch.emergencyContactPhone = normalizeOptional(input.emergencyContactPhone);
  }

  // 紧急联系人按「改后最终态」校验成对：允许分两次只传姓名/只传电话，但不允许最终只留一半
  if (input.emergencyContactName !== undefined || input.emergencyContactPhone !== undefined) {
    const nextName =
      input.emergencyContactName !== undefined
        ? normalizeOptional(input.emergencyContactName)
        : row.emergencyContactName;
    const nextPhone =
      input.emergencyContactPhone !== undefined
        ? normalizeOptional(input.emergencyContactPhone)
        : row.emergencyContactPhone;
    if (Boolean(nextName) !== Boolean(nextPhone)) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        "紧急联系人的姓名与电话须同时填写（或同时清空）",
        400,
      );
    }
  }

  if (
    row.status === "CANCELLED" &&
    (input.roles !== undefined ||
      input.storeId !== undefined ||
      input.orgUnitId !== undefined ||
      input.scopeStoreIds !== undefined ||
      input.permissionGrants !== undefined ||
      input.permissionRevokes !== undefined)
  ) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "已注销员工不可再调整角色、归属或权限例外",
      400,
    );
  }

  if (input.roles !== undefined || input.storeId !== undefined || input.orgUnitId !== undefined) {
    const nextRoles = input.roles ?? currentRoles;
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
    const nextRoles = input.roles ?? currentRoles;
    const nextStoreId = input.storeId !== undefined ? input.storeId : row.storeId;
    const nextOrgUnitId = input.orgUnitId !== undefined ? input.orgUnitId : row.orgUnitId;
    const nextScopeStoreIds =
      input.scopeStoreIds !== undefined ? input.scopeStoreIds : (row.scopeStoreIds ?? []);
    await validateScopeStoreIds(nextScopeStoreIds, nextRoles, nextStoreId, nextOrgUnitId);
  }

  // 权限例外：取「改后」最终态校验（角色改为超管时必须清空例外，不能留半套配置）
  const nextRoles = input.roles ?? currentRoles;
  const nextGrants =
    input.permissionGrants !== undefined
      ? normalizePermissionCodes(input.permissionGrants)
      : normalizePermissionCodes(row.permissionGrants);
  const nextRevokes =
    input.permissionRevokes !== undefined
      ? normalizePermissionCodes(input.permissionRevokes)
      : normalizePermissionCodes(row.permissionRevokes);

  if (isSelf) {
    if (
      currentRoles.includes(ROLE_CODES.SUPER_ADMIN) &&
      !nextRoles.includes(ROLE_CODES.SUPER_ADMIN)
    ) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        "不能移除自己账号的超级管理员角色，请由其他超级管理员操作",
        400,
      );
    }
    if (
      !sameCodeSet(nextGrants, normalizePermissionCodes(row.permissionGrants)) ||
      !sameCodeSet(nextRevokes, normalizePermissionCodes(row.permissionRevokes))
    ) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        "不能修改自己账号的权限例外，请由其他超级管理员操作",
        400,
      );
    }
  }

  if (
    input.permissionGrants !== undefined ||
    input.permissionRevokes !== undefined ||
    input.roles !== undefined
  ) {
    const overrides = validatePermissionOverrides({
      roles: nextRoles,
      grants: nextGrants,
      revokes: nextRevokes,
    });
    patch.permissionGrants = overrides.grants;
    patch.permissionRevokes = overrides.revokes;
  }

  try {
    const updated = await employeeRepo.updateById(id, patch);
    if (!updated) throw new BusinessError(ERROR_CODES.NOT_FOUND, "员工不存在", 404);
    // 审计：只记变更字段名；权限例外单独记一条（只含权限码）
    const changed = changedFieldNames(row, input);
    const permFields = changed.filter((f) => f === "permissionGrants" || f === "permissionRevokes");
    const profileFields = changed.filter(
      (f) => f !== "permissionGrants" && f !== "permissionRevokes",
    );
    if (profileFields.length > 0) {
      await logEmployeeChange(updated, { change: "UPDATE", fields: profileFields });
    }
    if (permFields.length > 0) {
      await logEmployeeChange(updated, {
        change: "PERMISSIONS",
        grants: (updated.permissionGrants ?? []) as string[],
        revokes: (updated.permissionRevokes ?? []) as string[],
      });
    }
    return toProfile(updated);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "手机号已被其他员工使用", 409);
    }
    throw err;
  }
}

/**
 * 员工权限明细：角色基线 + 账号例外 + 合并后的生效集合。
 * 三类值一次给全，前端编辑时能区分「角色本来就有」「额外授予」「已收回」，
 * 排查越权/少权时也只需要看这一个接口。
 */
export async function getEmployeePermissions(id: string): Promise<EmployeePermissions> {
  const row = await getRowOrThrow(id);
  const roles = row.roles as RoleCode[];
  const grants = normalizePermissionCodes(row.permissionGrants) as PermissionCode[];
  const revokes = normalizePermissionCodes(row.permissionRevokes) as PermissionCode[];
  const rolePermissions = await loadPermissions(roles);
  const effective = await loadPermissions(roles, { grants, revokes });
  return {
    employeeId: row.id,
    roles,
    rolePermissions: [...rolePermissions].sort() as PermissionCode[],
    grants,
    revokes,
    effective: [...effective].sort() as PermissionCode[],
  };
}

/**
 * 覆盖式保存账号级权限例外（独立「权限」弹窗）。
 * 立即生效：例外不进角色缓存，下一次请求的 authenticate 就按新集合判定。
 */
export async function setEmployeePermissions(
  id: string,
  input: SetEmployeePermissionsInput,
  operatorId: string,
): Promise<EmployeePermissions> {
  const row = await getRowOrThrow(id);
  if (row.status === "CANCELLED") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "已注销员工不可再调整权限", 400);
  }
  if (row.id === operatorId) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "不能修改自己账号的权限例外，请由其他超级管理员操作",
      400,
    );
  }
  const overrides = validatePermissionOverrides({
    roles: row.roles as RoleCode[],
    grants: input.grants,
    revokes: input.revokes,
  });
  await employeeRepo.updateById(id, {
    permissionGrants: overrides.grants,
    permissionRevokes: overrides.revokes,
  });
  await logEmployeeChange(row, {
    change: "PERMISSIONS",
    grants: overrides.grants,
    revokes: overrides.revokes,
  });
  return getEmployeePermissions(id);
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
  await logEmployeeChange(updated ?? row, { change: "DISABLE" });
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
  await logEmployeeChange(updated ?? row, { change: "ENABLE" });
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
  await logEmployeeChange(updated ?? row, {
    change: "CANCEL",
    leftDate: updated?.leftDate ?? null,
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
  await logEmployeeChange(row, { change: "RESET_PASSWORD" });
  return toProfile(updated ?? row);
}

/** 本人修改密码：校验原密码；成功后不再要求改密（当前会话保持有效） */
export async function changeOwnPassword(
  employeeId: string,
  input: ChangePasswordInput,
): Promise<void> {
  const row = await getRowOrThrow(employeeId);
  // oldPassword 只在调用方传了时校验：移动端已登录后改密不再要求重输旧密码。
  if (input.oldPassword !== undefined) {
    const ok = await verifyPassword(input.oldPassword, row.passwordHash);
    if (!ok) throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "原密码不正确", 400);
  }
  // 「不能与原密码相同」用哈希比对判断，不依赖调用方是否传了 oldPassword。
  if (await verifyPassword(input.newPassword, row.passwordHash)) {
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
  await logEmployeeChange(row, { change: "SET_FUND_PIN" });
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
  if (!roles.some((r) => (FUND_REVIEW_ROLES as readonly RoleCode[]).includes(r)))
    throw reviewError();
  if (!row.fundPinHash || !(await verifyPassword(pin, row.fundPinHash))) throw reviewError();
  return { approverId: row.id, approverName: row.name };
}

/** 供 auth 模块经门面调用：登录时按工号取账户（含密码哈希） */
export function findAccountForLogin(employeeNo: string): Promise<EmployeeRow | null> {
  return employeeRepo.findByEmployeeNo(employeeNo);
}

/** 供 auth 模块经门面调用：按主键取认证所需状态（状态 / 令牌版本 / 身份信息） */
export async function getAuthState(employeeId: string): Promise<{
  status: EmployeeStatus;
  tokenVersion: number;
  authUser: AuthUser;
  permissionOverrides: { grants: string[]; revokes: string[] };
} | null> {
  const row = await employeeRepo.findById(employeeId);
  if (!row) return null;
  return {
    status: row.status as EmployeeStatus,
    tokenVersion: row.tokenVersion,
    authUser: toAuthUser(row),
    // 账号级例外随员工行返回：鉴权链路零额外查询，改完下一次请求即生效
    permissionOverrides: {
      grants: normalizePermissionCodes(row.permissionGrants),
      revokes: normalizePermissionCodes(row.permissionRevokes),
    },
  };
}
