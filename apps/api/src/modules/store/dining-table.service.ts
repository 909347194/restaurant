/**
 * 桌台档案业务逻辑：店外管理端配置（建/改/启停/删除），店内收银台只读消费。
 * 写门槛在 route 层挂 PAGE_ACCESS.diningTables（超管 + 店长）；
 * 读不设静态门槛（desktop 各职能线开台需读），但一律经 resolveStoreScope 数据范围过滤。
 */
import {
  ERROR_CODES,
  type CreateDiningTableInput,
  type DiningTable,
  type UpdateDiningTableInput,
} from "@restaurant/shared";
import { BusinessError } from "../../core/errors/business.error.js";
import { diningTableRepo } from "./dining-table.repo.js";
import type { DiningTableRow } from "./dining-table.table.js";
import { assertStoreInScope, requireWritable, resolveStoreScope } from "./store.scope.js";

function toDto(row: DiningTableRow): DiningTable {
  return {
    id: row.id,
    storeId: row.storeId,
    name: row.name,
    zone: row.zone,
    capacity: row.capacity,
    status: row.status as DiningTable["status"],
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
  };
}

function conflict(message: string): never {
  throw new BusinessError(ERROR_CODES.CONFLICT, message, 409);
}
function notFound(message: string): never {
  throw new BusinessError(ERROR_CODES.NOT_FOUND, message, 404);
}

/** 只读：任意登录用户在自己门店范围内可读（desktop 开台依赖）。越店 403。 */
export async function listDiningTables(storeId: string): Promise<DiningTable[]> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  return (await diningTableRepo.listByStore(storeId)).map(toDto);
}

/** 写：先做静态门槛之外的范围与可写校验，再校验同店名称唯一。 */
export async function createDiningTable(
  storeId: string,
  input: CreateDiningTableInput,
): Promise<DiningTable> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, storeId);
  if (await diningTableRepo.findByName(storeId, input.name)) {
    conflict(`桌台「${input.name}」已存在`);
  }
  return toDto(
    await diningTableRepo.insert({
      storeId,
      name: input.name,
      zone: input.zone ?? null,
      capacity: input.capacity,
      status: input.status,
      sortOrder: input.sortOrder,
    }),
  );
}

export async function updateDiningTable(
  id: string,
  input: UpdateDiningTableInput,
): Promise<DiningTable> {
  const row = await diningTableRepo.findById(id);
  if (!row) notFound("桌台不存在");
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, row.storeId);

  if (input.name !== undefined && input.name !== row.name) {
    if (await diningTableRepo.findByName(row.storeId, input.name)) {
      conflict(`桌台「${input.name}」已存在`);
    }
  }
  const updated = await diningTableRepo.update(id, {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.zone !== undefined ? { zone: input.zone } : {}),
    ...(input.capacity !== undefined ? { capacity: input.capacity } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
  });
  return toDto(updated!);
}

export async function deleteDiningTable(id: string): Promise<void> {
  const row = await diningTableRepo.findById(id);
  if (!row) notFound("桌台不存在");
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, row.storeId);
  await diningTableRepo.delete(id);
}
