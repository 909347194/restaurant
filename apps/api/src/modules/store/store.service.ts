/**
 * store 业务逻辑：组织树 / 门店 / 品牌菜品库 / 门店菜品。
 * 权限：组织树与菜品库仅超管维护；门店与门店菜品按数据范围（超管全量、门店本店、财务只读）。
 * 价格：门店改价须落在品牌菜品 [minPrice, maxPrice]，service 校验 + DB 触发器双保险。
 */
import {
  ERROR_CODES,
  HQ_UNIT_CODE,
  ROLE_CODES,
  type CreateDishInput,
  type CreateOrgUnitInput,
  type CreateStoreDishInput,
  type CreateStoreInput,
  type Dish,
  type ListDishesQuery,
  type ListStoreDishesQuery,
  type OrgUnit,
  type OrgSubtree,
  type Store,
  type StoreDish,
  type UpdateDishInput,
  type UpdateOrgUnitInput,
  type UpdateStoreDishInput,
  type UpdateStoreInput,
} from "@restaurant/shared";
import type { RoleCode } from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { dishRepo, orgUnitRepo, storeDishRepo, storeRepo } from "./store.repo.js";
import { assertStoreInScope, requireWritable, resolveStoreScope } from "./store.scope.js";
import type {
  DishRow,
  OrgUnitRow,
  StoreDishRow,
  StoreRow,
} from "./store.table.js";

function currentRoles(): RoleCode[] {
  return (getContext().roles ?? []) as RoleCode[];
}

function requireSuper(): void {
  if (!currentRoles().includes(ROLE_CODES.SUPER_ADMIN)) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "仅超级管理员可执行此操作", 403);
  }
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

function toOrgUnit(row: OrgUnitRow): OrgUnit {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    type: row.type as OrgUnit["type"],
    parentId: row.parentId,
    status: row.status as OrgUnit["status"],
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
  };
}

function toStore(row: StoreRow): Store {
  return {
    id: row.id,
    orgUnitId: row.orgUnitId,
    name: row.name,
    address: row.address,
    phone: row.phone,
    businessHours: row.businessHours,
    status: row.status as Store["status"],
    createdAt: row.createdAt.toISOString(),
  };
}

function toDish(row: DishRow): Dish {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    category: row.category,
    description: row.description,
    imageUrl: row.imageUrl,
    guidePrice: Number(row.guidePrice),
    minPrice: Number(row.minPrice),
    maxPrice: Number(row.maxPrice),
    status: row.status as Dish["status"],
    createdAt: row.createdAt.toISOString(),
  };
}

function toStoreDish(sd: StoreDishRow, dish?: DishRow): StoreDish {
  return {
    id: sd.id,
    storeId: sd.storeId,
    dishId: sd.dishId,
    price: Number(sd.price),
    status: sd.status as StoreDish["status"],
    dish: dish ? toDish(dish) : undefined,
    createdAt: sd.createdAt.toISOString(),
  };
}

// ---------- 组织树 ----------

/** 组织树全量（配置态：前端自行构树） */
export async function listOrgUnits(): Promise<OrgUnit[]> {
  return (await orgUnitRepo.list()).map(toOrgUnit);
}

/** 取某节点的子树（含自身）：配置时递归已写闭包，请求时 O(1) 查表 */
export async function getOrgSubtree(id: string): Promise<OrgSubtree> {
  const row = await orgUnitRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "组织单元不存在", 404);
  return { unit: toOrgUnit(row), descendantIds: await orgUnitRepo.descendantIds(id) };
}

/** 新建组织单元（仅超管）：父节点须存在且非停用；写完立即维护闭包 */
export async function createOrgUnit(input: CreateOrgUnitInput): Promise<OrgUnit> {
  requireSuper();
  const parent = await orgUnitRepo.findById(input.parentId);
  if (!parent) throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "父节点不存在", 400);
  if (parent.status === "DISABLED") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "不能在停用节点下新建", 400);
  }
  if (input.type === "REGION" && parent.type !== "HQ") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "区域只能挂在总部下", 400);
  }
  if (input.type === "STORE" && parent.type !== "REGION" && parent.type !== "HQ") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "门店只能挂在区域或总部下", 400);
  }
  try {
    const row = await orgUnitRepo.insert({
      code: input.code,
      name: input.name,
      type: input.type,
      parentId: input.parentId,
      sortOrder: input.sortOrder,
      status: "ACTIVE",
    });
    await orgUnitRepo.insertClosureForNewNode(row.id, row.parentId);
    return toOrgUnit(row);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "组织单元编码已存在", 409);
    }
    throw err;
  }
}

/** 修改组织单元（仅超管）：总部节点不可停用/改名，避免破坏根语义 */
export async function updateOrgUnit(id: string, input: UpdateOrgUnitInput): Promise<OrgUnit> {
  requireSuper();
  const row = await orgUnitRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "组织单元不存在", 404);
  if (row.code === HQ_UNIT_CODE && input.name !== undefined) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "总部节点名称不可修改", 400);
  }
  const patch: Partial<typeof row> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;
  return toOrgUnit((await orgUnitRepo.updateById(id, patch)) ?? row);
}

// ---------- 门店 ----------

/** 可见门店列表（按数据范围） */
export async function listStores(): Promise<Store[]> {
  const scope = await resolveStoreScope();
  if (scope.storeIds.length === 0) return [];
  const rows = scope.crossStore
    ? await storeRepo.listAll()
    : await storeRepo.listByIds(scope.storeIds);
  return rows.map(toStore);
}

/** 新建门店（仅超管）：组织单元须为 STORE 类型且尚未绑定门店 */
export async function createStore(input: CreateStoreInput): Promise<Store> {
  requireSuper();
  const unit = await orgUnitRepo.findById(input.orgUnitId);
  if (!unit || unit.type !== "STORE") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "必须选择门店类型的组织单元", 400);
  }
  const exists = await storeRepo.findByOrgUnitId(input.orgUnitId);
  if (exists) throw new BusinessError(ERROR_CODES.CONFLICT, "该组织单元已绑定门店", 409);
  try {
    const row = await storeRepo.insert({
      orgUnitId: input.orgUnitId,
      name: unit.name,
      address: input.address ?? null,
      phone: input.phone ?? null,
      businessHours: input.businessHours ?? null,
      status: "ACTIVE",
    });
    return toStore(row);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "该组织单元已绑定门店", 409);
    }
    throw err;
  }
}

async function getStoreInScope(id: string): Promise<StoreRow> {
  const scope = await resolveStoreScope();
  const row = await storeRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
  assertStoreInScope(scope, id);
  return row;
}

export async function getStore(id: string): Promise<Store> {
  return toStore(await getStoreInScope(id));
}

export async function updateStore(id: string, input: UpdateStoreInput): Promise<Store> {
  await getStoreInScope(id);
  const scope = await resolveStoreScope();
  requireWritable(scope);
  const patch: Partial<StoreRow> = {};
  if (input.address !== undefined) patch.address = input.address;
  if (input.phone !== undefined) patch.phone = input.phone;
  if (input.businessHours !== undefined) patch.businessHours = input.businessHours;
  if (input.status !== undefined) patch.status = input.status;
  return toStore((await storeRepo.updateById(id, patch))!);
}

// ---------- 品牌菜品库（仅超管） ----------

export async function listDishes(query: ListDishesQuery): Promise<{ list: Dish[]; total: number }> {
  const { rows, total } = await dishRepo.list(query);
  return { list: rows.map(toDish), total };
}

export async function createDish(input: CreateDishInput): Promise<Dish> {
  requireSuper();
  try {
    const row = await dishRepo.insert({
      code: input.code,
      name: input.name,
      category: input.category ?? null,
      description: input.description ?? null,
      imageUrl: input.imageUrl ?? null,
      guidePrice: String(input.guidePrice),
      minPrice: String(input.minPrice),
      maxPrice: String(input.maxPrice),
      status: "ENABLED",
    });
    return toDish(row);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "菜品编码已存在", 409);
    }
    throw err;
  }
}

export async function updateDish(id: string, input: UpdateDishInput): Promise<Dish> {
  requireSuper();
  const row = await dishRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "菜品不存在", 404);
  const patch: Partial<DishRow> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.category !== undefined) patch.category = input.category;
  if (input.description !== undefined) patch.description = input.description;
  if (input.imageUrl !== undefined) patch.imageUrl = input.imageUrl;
  if (input.guidePrice !== undefined) patch.guidePrice = String(input.guidePrice);
  if (input.minPrice !== undefined) patch.minPrice = String(input.minPrice);
  if (input.maxPrice !== undefined) patch.maxPrice = String(input.maxPrice);
  if (input.status !== undefined) patch.status = input.status;

  // 合并后校验范围仍成立（防止只改一端导致范围失效）
  const merged = { ...row, ...patch };
  const min = Number(merged.minPrice);
  const guide = Number(merged.guidePrice);
  const max = Number(merged.maxPrice);
  if (!(min <= guide && guide <= max)) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "价格范围须满足：下限 ≤ 指导价 ≤ 上限", 400);
  }
  return toDish((await dishRepo.updateById(id, patch))!);
}

// ---------- 门店菜品 ----------

/** 门店在售菜品列表（含价格），按数据范围限定到具体门店 */
export async function listStoreDishes(
  storeId: string,
  query: ListStoreDishesQuery,
): Promise<{ list: StoreDish[]; total: number }> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  const { rows, total } = await storeDishRepo.listByStore(storeId, query);
  return {
    list: rows.map((r) => toStoreDish(r.storeDish, r.dish)),
    total,
  };
}

/** 门店上架菜品：价格默认取指导价，须落在总部范围内 */
export async function addStoreDish(storeId: string, input: CreateStoreDishInput): Promise<StoreDish> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, storeId);

  const dish = await dishRepo.findById(input.dishId);
  if (!dish) throw new BusinessError(ERROR_CODES.NOT_FOUND, "菜品不存在", 404);
  if (dish.status === "DISABLED") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "菜品已在品牌层停用，不可上架", 400);
  }
  const price = input.price ?? Number(dish.guidePrice);
  const min = Number(dish.minPrice);
  const max = Number(dish.maxPrice);
  if (price < min || price > max) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      `售价须在总部价格范围 ${min.toFixed(2)} ~ ${max.toFixed(2)} 内`,
      400,
    );
  }
  const existing = await storeDishRepo.findByStoreAndDish(storeId, dish.id);
  if (existing) throw new BusinessError(ERROR_CODES.CONFLICT, "该菜品已在本店上架", 409);
  try {
    const row = await storeDishRepo.insert({
      storeId,
      dishId: dish.id,
      price: String(price),
      status: "ON_SALE",
    });
    return toStoreDish(row, dish);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "该菜品已在本店上架", 409);
    }
    throw err;
  }
}

/** 门店改价 / 上下架：改价重新校验范围；财务只读 */
export async function updateStoreDish(
  storeId: string,
  storeDishId: string,
  input: UpdateStoreDishInput,
): Promise<StoreDish> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, storeId);

  const current = await storeDishRepo.findById(storeDishId);
  if (!current || current.storeId !== storeId) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店菜品不存在", 404);
  }

  const patch: Partial<StoreDishRow> = {};
  if (input.status !== undefined) patch.status = input.status;
  if (input.price !== undefined) {
    const dish = await dishRepo.findById(current.dishId);
    if (!dish) throw new BusinessError(ERROR_CODES.NOT_FOUND, "菜品不存在", 404);
    const min = Number(dish.minPrice);
    const max = Number(dish.maxPrice);
    if (input.price < min || input.price > max) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `售价须在总部价格范围 ${min.toFixed(2)} ~ ${max.toFixed(2)} 内`,
        400,
      );
    }
    patch.price = String(input.price);
  }
  const updated = await storeDishRepo.updateById(storeDishId, patch);
  return toStoreDish(updated!);
}
