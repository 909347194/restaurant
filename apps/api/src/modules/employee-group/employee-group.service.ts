/**
 * 门店员工分组（排班页「快捷名单」）业务规则。
 *
 * 口径（2026-12-29 用户确认）：
 * - 快捷名单只是排班页的显示筛选，不是权限边界：不改「谁能排谁」——店长 / 厨师长仍可给全店在职员工排班；
 * - 读 / 写权限沿用 schedule:manage（店长 / 厨师长 / 副厨师长经继承），门店数据范围收口同排班：
 *   读按 assertStoreInScope，写再要求 requireWritable；
 * - 成员写入时必须全部是本店在职员工（与排班同一份 roster 口径）；读取时过滤已离职的人
 *   （成员关系仍留在库里，下次保存自然清掉）；
 * - 保存是「整店整体替换」：内容没变直接返回（不写库、不记日志）；
 *   变了则同一事务内删旧建新并登记操作日志 EMPLOYEE_GROUP_CHANGE（前后快照），避免半截名单。
 */
import {
  ERROR_CODES,
  PERMISSIONS,
  type EmployeeGroupListResponse,
  type EmployeeGroupQuery,
  type SaveEmployeeGroupsInput,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { getAuthState } from "../employee/employee.service.js";
import { recordOperationLogTx } from "../operation-log/operation-log.recorder.js";
import { storeRepo } from "../store/store.repo.js";
import {
  assertPermission,
  assertStoreInScope,
  requireWritable,
  resolveStoreScope,
} from "../store/store.scope.js";
import { employeeGroupRepo, type EmployeeGroupRecord } from "./employee-group.repo.js";

interface ScheduleManagerOperator {
  id: string;
  name: string;
}

async function currentOperator(): Promise<ScheduleManagerOperator> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const state = await getAuthState(ctx.userId);
  if (!state || state.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "仅在职员工可以操作快捷名单", 403);
  }
  return { id: ctx.userId, name: state.authUser.name };
}

/**
 * 权限与门店范围门槛：与排班管理同一套——范围可见（写再加范围可写）+ 持 schedule:manage + 门店存在。
 * 顺序与 schedule.service 保持一致（先范围、再可写、再功能权限、最后查门店）。
 */
async function requireScheduleManageScope(
  storeId: string,
  options: { writable?: boolean } = {},
): Promise<{ name: string; orgUnitId: string }> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  if (options.writable) requireWritable(scope);
  assertPermission("无排班管理权限", PERMISSIONS.SCHEDULE_MANAGE);
  const store = await storeRepo.findById(storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
  return store;
}

/** 名单比对 / 快照只关心「名字 + 成员顺序」，不关心主键 */
interface GroupShape {
  name: string;
  employeeIds: readonly string[];
}

function sameGroupList(a: readonly GroupShape[], b: readonly GroupShape[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (group, index) =>
      group.name === b[index]!.name &&
      group.employeeIds.length === b[index]!.employeeIds.length &&
      group.employeeIds.every((id, memberIndex) => id === b[index]!.employeeIds[memberIndex]),
  );
}

/** 操作日志里的快照：只记「名单名 + 成员 id」，便于追溯某天把谁圈进了哪个名单 */
function toLogSnapshot(groups: readonly GroupShape[]): {
  groups: Array<{ name: string; employeeIds: string[] }>;
} {
  return {
    groups: groups.map((group) => ({ name: group.name, employeeIds: [...group.employeeIds] })),
  };
}

/** 读：本店快捷名单（过滤已离职成员，保持原顺序） */
export async function listEmployeeGroups(
  query: EmployeeGroupQuery,
): Promise<EmployeeGroupListResponse> {
  const store = await requireScheduleManageScope(query.storeId);
  const [groups, activeIds] = await Promise.all([
    employeeGroupRepo.listByStore(query.storeId),
    employeeGroupRepo.listActiveRosterIds(query.storeId, store.orgUnitId),
  ]);
  return {
    storeId: query.storeId,
    groups: groups.map((group) => ({
      ...group,
      employeeIds: group.employeeIds.filter((employeeId) => activeIds.has(employeeId)),
    })),
  };
}

/** 保存：整店整体替换（内容未变化时幂等返回，不写库不记日志） */
export async function saveEmployeeGroups(
  input: SaveEmployeeGroupsInput,
): Promise<EmployeeGroupListResponse> {
  const operator = await currentOperator();
  const store = await requireScheduleManageScope(input.storeId, { writable: true });

  const activeIds = await employeeGroupRepo.listActiveRosterIds(input.storeId, store.orgUnitId);
  for (const group of input.groups) {
    const invalid = group.employeeIds.find((employeeId) => !activeIds.has(employeeId));
    if (invalid) {
      throw new BusinessError(
        ERROR_CODES.FORBIDDEN,
        `名单「${group.name}」里只能放本店在职员工`,
        403,
      );
    }
  }

  const rawBefore = await employeeGroupRepo.listByStore(input.storeId);
  // 比较口径 = 当前在职可见的名单（与读接口一致）：库里残留的离职成员不算「变化」，避免每次保存都无意义重写
  const before: EmployeeGroupRecord[] = rawBefore.map((group) => ({
    ...group,
    employeeIds: group.employeeIds.filter((employeeId) => activeIds.has(employeeId)),
  }));
  const next = input.groups.map((group) => ({
    name: group.name,
    employeeIds: [...group.employeeIds],
  }));
  if (sameGroupList(before, next)) {
    return { storeId: input.storeId, groups: before };
  }

  const after = await db.transaction(async (tx) => {
    const saved = await employeeGroupRepo.replaceStoreGroupsInTx(
      tx,
      input.storeId,
      next,
      operator.id,
    );
    await recordOperationLogTx(tx, {
      storeId: input.storeId,
      action: "EMPLOYEE_GROUP_CHANGE",
      targetType: "EMPLOYEE_GROUP",
      targetId: input.storeId,
      targetLabel: `${store.name} 排班快捷名单`,
      before: toLogSnapshot(before),
      after: toLogSnapshot(saved),
      reason: null,
      operatorId: operator.id,
      operatorName: operator.name,
    });
    return saved;
  });

  return { storeId: input.storeId, groups: after };
}
