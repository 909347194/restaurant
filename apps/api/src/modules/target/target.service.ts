/**
 * 门店月度目标（营收 / 食材率 / 人工率 / 净利）：总部财务与超管设定。
 * 目标只用于经营总览的「达成率 / 是否达标」展示，不参与任何财务口径计算。
 */
import { ERROR_CODES } from "@restaurant/shared";
import type {
  ListTargetsQuery,
  StoreTarget,
  TargetList,
  UpsertTargetInput,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { storeRepo } from "../store/store.repo.js";
import { targetRepo, type StoreTargetListRow } from "./target.repo.js";
import type { StoreTargetRow } from "./target.table.js";

const nullableNumber = (v: string | null): number | null => (v === null ? null : Number(v));

export function toStoreTarget(row: StoreTargetRow, storeName: string): StoreTarget {
  return {
    id: row.id,
    storeId: row.storeId,
    storeName,
    month: row.periodMonth,
    revenueTarget: Number(row.revenueTarget),
    foodCostRateTarget: nullableNumber(row.foodCostRateTarget),
    laborRateTarget: nullableNumber(row.laborRateTarget),
    netProfitTarget: nullableNumber(row.netProfitTarget),
    updatedByName: row.updatedByName,
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function currentOperator(): Promise<{ id: string; name: string }> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const operator = await employeeRepo.findById(ctx.userId);
  if (!operator) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "操作人不存在", 401);
  return { id: operator.id, name: operator.name };
}

export async function listTargets(query: ListTargetsQuery): Promise<TargetList> {
  const scope = await resolveStoreScope();
  const rows: StoreTargetListRow[] = await targetRepo.listByMonth(query.month, scope.storeIds);
  return { month: query.month, items: rows.map((r) => toStoreTarget(r, r.storeName)) };
}

export async function upsertTarget(input: UpsertTargetInput): Promise<StoreTarget> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);
  const operator = await currentOperator();
  const toNumeric = (n: number | null | undefined): string | null =>
    n === null || n === undefined ? null : n.toFixed(2);
  const row = await targetRepo.upsert({
    storeId: input.storeId,
    month: input.month,
    revenueTarget: input.revenueTarget.toFixed(2),
    foodCostRateTarget: toNumeric(input.foodCostRateTarget),
    laborRateTarget: toNumeric(input.laborRateTarget),
    netProfitTarget: toNumeric(input.netProfitTarget),
    updatedBy: operator.id,
    updatedByName: operator.name,
  });
  const storeName = (await storeRepo.listByIds([input.storeId]))[0]?.name ?? "—";
  return toStoreTarget(row, storeName);
}

export async function deleteTarget(id: string): Promise<void> {
  const existing = await targetRepo.findById(id);
  if (!existing) throw new BusinessError(ERROR_CODES.NOT_FOUND, "目标不存在", 404);
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, existing.storeId);
  await targetRepo.remove(id);
}