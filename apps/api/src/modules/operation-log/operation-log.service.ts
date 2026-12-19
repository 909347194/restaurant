/**
 * operation-log 业务逻辑：操作日志查询（店外管理端审计视角）。
 * 数据范围：复用 resolveStoreScope()（超管/财务跨店，门店职能线仅本店）。
 */
import type {
  ListOperationLogsQuery,
  OperationLog,
  OperationLogActionType,
  OperationLogTargetType,
} from "@restaurant/shared";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { operationLogRepo } from "./operation-log.repo.js";
import type { OperationLogRow } from "./operation-log.table.js";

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
