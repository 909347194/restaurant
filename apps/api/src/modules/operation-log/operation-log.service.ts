/**
 * operation-log 业务逻辑：操作日志查询（店外管理端审计视角）。
 * 数据范围：复用 resolveStoreScope()（超管/财务跨店，门店职能线仅本店）。
 */
import {
  ERROR_CODES,
  type ListOperationLogsQuery,
  type OperationLog,
  type OperationLogActionType,
  type OperationLogTargetType,
} from "@restaurant/shared";
import { BusinessError } from "../../core/errors/business.error.js";
import { getContext } from "../../core/context/als.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { storeRepo } from "../store/store.repo.js";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { recordOperationLog } from "./operation-log.recorder.js";
import { operationLogRepo } from "./operation-log.repo.js";
import type { OperationLogRow } from "./operation-log.table.js";
import type { RecordStoreSwitchInput } from "./operation-log.schema.js";

function toOperationLog(row: OperationLogRow, storeName?: string | null): OperationLog {
  return {
    id: row.id,
    storeId: row.storeId ?? null,
    ...(storeName ? { storeName } : {}),
    action: row.action as OperationLogActionType,
    targetType: row.targetType as OperationLogTargetType,
    targetId: row.targetId,
    targetLabel: row.targetLabel,
    before: row.before === null || row.before === undefined ? null : JSON.stringify(row.before),
    after: row.after === null || row.after === undefined ? null : JSON.stringify(row.after),
    reason: row.reason,
    operatorId: row.operatorId,
    operatorName: row.operatorName,
    approverId: row.approverId ?? null,
    approverName: row.approverName ?? null,
    source: row.source as OperationLog["source"],
    createdAt: row.createdAt.toISOString(),
  };
}

/** 操作日志列表：按数据范围过滤 + 门店/动作/对象/时间过滤。 */
export async function listOperationLogs(
  query: ListOperationLogsQuery,
): Promise<{ list: OperationLog[]; total: number }> {
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  // 跨店视角（超管/财务）还要看总部级日志（store_id 为空）；门店级用户看不到
  if (storeIds.length === 0 && !scope.crossStore) return { list: [], total: 0 };
  const { rows, total } = await operationLogRepo.list(storeIds, scope.crossStore, query);
  return { list: rows.map((r) => toOperationLog(r.log, r.storeName)), total };
}

/**
 * 切店留痕：收银台切换当前操作门店属「对外可见的上下文切换」，记一条审计。
 * 安全口径：操作人从 ALS 身份取（不信任客户端）；from/to 都在调用者 scope 内才允许记录，
 * 越店切换在写日志阶段即被拒——与写入类接口同一道数据范围闸门。
 */
export async function recordStoreSwitch(input: RecordStoreSwitchInput): Promise<void> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);

  const scope = await resolveStoreScope();
  if (input.fromStoreId) assertStoreInScope(scope, input.fromStoreId);
  assertStoreInScope(scope, input.toStoreId);
  if (input.fromStoreId === input.toStoreId) return; // 同店切换不产生噪音

  const operator = await employeeRepo.findById(ctx.userId);
  if (!operator) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "操作人不存在", 401);
  const toStore = await storeRepo.findById(input.toStoreId);

  await recordOperationLog({
    storeId: input.toStoreId,
    action: "STORE_SWITCH",
    targetType: "STORE",
    targetId: input.toStoreId,
    targetLabel: toStore?.name ?? input.toStoreId,
    before: input.fromStoreId ? { storeId: input.fromStoreId } : null,
    after: { storeId: input.toStoreId },
    reason: "收银台切换当前操作门店",
    operatorId: operator.id,
    operatorName: operator.name,
  });
}
