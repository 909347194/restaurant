/**
 * store 业务逻辑：组织树 / 门店 / 品牌菜品库 / 门店菜品。
 * 权限：组织树与菜品库仅超管维护；门店与门店菜品按数据范围（超管全量、门店本店、财务只读）。
 * 价格：门店改价须落在品牌菜品 [minPrice, maxPrice]，service 校验 + DB 触发器双保险；
 *       改价与沽清都走 PATCH，按权限码在 service 内做字段级判定：改价要 menu:price:write（不含经理），
 *       只改 status 额外放行 pos:floor:write（前厅要能报「卖完了」，不必等店长）。
 */
import {
  DEFAULT_KDS_ROTATE_SECONDS,
  DEFAULT_KITCHEN_PRINT_TIMING,
  ERROR_CODES,
  HQ_UNIT_CODE,
  PERMISSIONS,
  type AvailableGoodsQuery,
  type Category,
  type CreateCategoryInput,
  type CreateDiningTableInput,
  type DiningTable,
  type CreateGoodsInput,
  type CreateOrgUnitInput,
  type CreateStoreGoodsInput,
  type CreateStoreInput,
  type Goods,
  type GoodsScope,
  type GoodsScopesResult,
  type ListGoodsQuery,
  type ListStoreGoodsQuery,
  type OrgUnit,
  type OrgSubtree,
  type Store,
  type SetGoodsScopesInput,
  type StoreGoods,
  type UpdateGoodsInput,
  type UpdateCategoryInput,
  type UpdateDiningTableInput,
  type UpdateOrgUnitInput,
  type UpdateStoreGoodsInput,
  type UpdateStoreInput,
} from "@restaurant/shared";
import { and, eq, sql } from "drizzle-orm";
import { getContext } from "../../core/context/als.js";
import { assertStoreMenuWriteSource } from "../../core/auth/token-source.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import {
  emitConsumerMenuChanged,
  emitConsumerStoreUpdated,
  emitKdsConfigChanged,
} from "../../infra/socket/socket.gateway.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { recordOperationLogTx } from "../operation-log/operation-log.recorder.js";
import {
  categoryRepo,
  diningTableRepo,
  goodsRepo,
  goodsScopeRepo,
  orgUnitRepo,
  storeGoodsRepo,
  storeRepo,
} from "./store.repo.js";
import {
  assertPermission,
  assertStoreInScope,
  requireWritable,
  resolveStoreScope,
} from "./store.scope.js";
import {
  buildStoreVisibilityContext,
  isGoodsSellableByStore,
  isGoodsVisibleToStore,
} from "./store.visibility.js";
import {
  goods,
  orgUnits,
  storeGoods,
  stores,
  type CategoryRow,
  type DiningTableRow,
  type GoodsRow,
  type GoodsScopeRow,
  type OrgUnitRow,
  type StoreGoodsRow,
  type StoreRow,
} from "./store.table.js";

/**
 * 总部配置写的 service 层二次校验（defense in depth）。
 * 与 route 层 requirePermission(STORE_CONFIG_WRITE) 同源——都查 ctx.permissions，
 * 不再用角色直判，避免两层口径漂移。功能权限只在 route 层"声明"，这里只做兜底复核。
 */
function requireStoreConfigWrite(): void {
  const permissions = getContext().permissions;
  if (!permissions?.has(PERMISSIONS.STORE_CONFIG_WRITE)) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "仅超级管理员可执行此操作", 403);
  }
}

/**
 * 当前操作人（姓名快照写审计，避免后续改名影响历史留痕）。
 * 仅 HTTP 入口调用（ALS 上下文存在）。
 */
async function currentOperator(): Promise<{ id: string; name: string }> {
  const ctx = getContext();
  if (!ctx.userId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "无法识别当前操作人", 401);
  }
  const operator = await employeeRepo.findById(ctx.userId);
  if (!operator) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "当前员工不存在或已注销", 401);
  }
  return { id: operator.id, name: operator.name };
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

/**
 * 门店坐标落 numeric(9,6)：Drizzle 返回字符串，写入也接受字符串；
 * null 保持 null（未配置围栏 ≠ 坐标为 0，0/0 是几内亚湾海面）。
 */
function toNumericCoordinate(value: number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value.toFixed(6);
}

function toStore(row: StoreRow): Store {
  return {
    id: row.id,
    orgUnitId: row.orgUnitId,
    name: row.name,
    address: row.address,
    phone: row.phone,
    businessHours: row.businessHours,
    latitude: row.latitude === null || row.latitude === undefined ? null : Number(row.latitude),
    longitude: row.longitude === null || row.longitude === undefined ? null : Number(row.longitude),
    kitchenPrintTiming: row.kitchenPrintTiming as Store["kitchenPrintTiming"],
    kdsAutoRotate: row.kdsAutoRotate,
    kdsRotateSeconds: row.kdsRotateSeconds,
    kdsRotateOrder: row.kdsRotateOrder as Store["kdsRotateOrder"],
    kdsShowWaitTime: row.kdsShowWaitTime,
    status: row.status as Store["status"],
    createdAt: row.createdAt.toISOString(),
  };
}

function toCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    parentId: row.parentId,
    sortOrder: row.sortOrder,
    status: row.status as Category["status"],
    createdAt: row.createdAt.toISOString(),
  };
}

function toGoods(row: GoodsRow): Goods {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    categoryId: row.categoryId,
    description: row.description,
    imageUrl: row.imageUrl,
    pricingType: row.pricingType as Goods["pricingType"],
    unit: row.unit as Goods["unit"],
    guidePrice: Number(row.guidePrice),
    minPrice: Number(row.minPrice),
    maxPrice: Number(row.maxPrice),
    distributionScope: row.distributionScope as Goods["distributionScope"],
    status: row.status as Goods["status"],
    createdAt: row.createdAt.toISOString(),
  };
}

function toStoreGoods(sd: StoreGoodsRow, goods?: GoodsRow): StoreGoods {
  const price = Number(sd.price);
  const priceOutOfRange = goods
    ? price < Number(goods.minPrice) || price > Number(goods.maxPrice)
    : false;
  return {
    id: sd.id,
    storeId: sd.storeId,
    goodsId: sd.goodsId,
    price,
    status: sd.status as StoreGoods["status"],
    priceOutOfRange,
    goods: goods ? toGoods(goods) : undefined,
    createdAt: sd.createdAt.toISOString(),
  };
}

function toGoodsScope(row: GoodsScopeRow): GoodsScope {
  return {
    id: row.id,
    goodsId: row.goodsId,
    orgUnitId: row.orgUnitId,
    createdAt: row.createdAt.toISOString(),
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
  requireStoreConfigWrite();
  const parent = await orgUnitRepo.findById(input.parentId);
  if (!parent) throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "父节点不存在", 400);
  if (parent.status === "DISABLED") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "不能在停用节点下新建", 400);
  }
  if (input.type === "CONCEPT" && parent.type !== "HQ" && parent.type !== "REGION") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "业态只能挂在总部或区域下", 400);
  }
  if (input.type === "REGION" && parent.type !== "HQ" && parent.type !== "CONCEPT") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "区域只能挂在总部或业态下", 400);
  }
  if (
    input.type === "STORE" &&
    parent.type !== "REGION" &&
    parent.type !== "HQ" &&
    parent.type !== "CONCEPT"
  ) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "门店只能挂在业态、区域或总部下", 400);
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
  requireStoreConfigWrite();
  const row = await orgUnitRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "组织单元不存在", 404);
  if (row.code === HQ_UNIT_CODE && input.name !== undefined) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "总部节点名称不可修改", 400);
  }
  const patch: Partial<typeof row> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;
  // 门店名称以组织单元与门店实体两处冗余保存：改名时同事务同步，避免组织树与门店列表/顾客端口径不一致
  if (row.type === "STORE" && input.name !== undefined) {
    const boundStore = await storeRepo.findByOrgUnitId(id);
    if (boundStore) {
      const updatedUnit = await db.transaction(async (tx) => {
        const [unit] = await tx
          .update(orgUnits)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(orgUnits.id, id))
          .returning();
        await tx
          .update(stores)
          .set({ name: input.name!, updatedAt: new Date() })
          .where(eq(stores.orgUnitId, id));
        return unit;
      });
      return toOrgUnit(updatedUnit ?? row);
    }
  }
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

/** 校验门店可以挂载的父组织节点（与组织单元创建规则保持一致） */
async function assertStoreParent(parentId: string): Promise<OrgUnitRow> {
  const parent = await orgUnitRepo.findById(parentId);
  if (!parent) throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "上级组织不存在", 400);
  if (parent.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "不能在停用组织下新建门店", 400);
  }
  if (parent.type !== "HQ" && parent.type !== "CONCEPT" && parent.type !== "REGION") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "门店只能挂在总部、业态或区域下", 400);
  }
  return parent;
}

/**
 * 新建门店（仅超管）：
 * - 传 orgUnitId：复用尚未绑定门店的 STORE 组织单元；
 * - 传 name + code + parentId：同一事务内创建 STORE 组织单元、闭包与门店实体，避免两步操作中途失败。
 */
export async function createStore(input: CreateStoreInput): Promise<Store> {
  requireStoreConfigWrite();
  if (input.orgUnitId) {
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
        latitude: toNumericCoordinate(input.latitude),
        longitude: toNumericCoordinate(input.longitude),
        kitchenPrintTiming: input.kitchenPrintTiming ?? DEFAULT_KITCHEN_PRINT_TIMING,
        kdsAutoRotate: input.kdsAutoRotate ?? true,
        kdsRotateSeconds: input.kdsRotateSeconds ?? DEFAULT_KDS_ROTATE_SECONDS,
        kdsRotateOrder: input.kdsRotateOrder ?? "FIFO",
        kdsShowWaitTime: input.kdsShowWaitTime ?? true,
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

  if (!input.name || !input.code || !input.parentId) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "请填写完整的门店名称、编码与上级组织", 400);
  }
  await assertStoreParent(input.parentId);
  try {
    const row = await db.transaction(async (tx) => {
      const [unit] = await tx
        .insert(orgUnits)
        .values({
          code: input.code!,
          name: input.name!,
          type: "STORE",
          parentId: input.parentId!,
          sortOrder: 0,
          status: "ACTIVE",
        })
        .returning();
      if (!unit) throw new Error("创建门店组织单元失败");
      await tx.execute(sql`
        insert into org_closure (ancestor_id, descendant_id, depth)
        select ancestor_id, ${unit.id}::uuid, depth + 1
        from org_closure
        where descendant_id = ${input.parentId}::uuid
        union all
        select ${unit.id}::uuid, ${unit.id}::uuid, 0
      `);
      const [store] = await tx
        .insert(stores)
        .values({
          orgUnitId: unit.id,
          name: input.name!,
          address: input.address ?? null,
          phone: input.phone ?? null,
          businessHours: input.businessHours ?? null,
          latitude: toNumericCoordinate(input.latitude),
          longitude: toNumericCoordinate(input.longitude),
          kitchenPrintTiming: input.kitchenPrintTiming ?? DEFAULT_KITCHEN_PRINT_TIMING,
          kdsAutoRotate: input.kdsAutoRotate ?? true,
          kdsRotateSeconds: input.kdsRotateSeconds ?? DEFAULT_KDS_ROTATE_SECONDS,
          kdsRotateOrder: input.kdsRotateOrder ?? "FIFO",
          kdsShowWaitTime: input.kdsShowWaitTime ?? true,
          status: "ACTIVE",
        })
        .returning();
      if (!store) throw new Error("创建门店失败");
      return store;
    });
    return toStore(row);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "门店编码已存在", 409);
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
  const current = await getStoreInScope(id);
  const scope = await resolveStoreScope();
  requireWritable(scope);
  // 字段级功能权限：
  // - 名称/地址/电话/营业时间/启停状态 = 门店基础档案，归总部配置写（超管）；
  // - 出单时机是收银动线设置，店长/经理与超管可改。
  const hasProfileField =
    input.name !== undefined ||
    input.address !== undefined ||
    input.phone !== undefined ||
    input.businessHours !== undefined ||
    input.latitude !== undefined ||
    input.longitude !== undefined ||
    input.status !== undefined;
  if (hasProfileField) {
    assertPermission("门店基础资料与启停状态由总部管理后台统一维护", PERMISSIONS.STORE_CONFIG_WRITE);
  }
  if (input.kitchenPrintTiming !== undefined) {
    assertPermission(
      "无门店出单时机设置权限（需店长/经理或超管）",
      PERMISSIONS.POS_CASHIER_WRITE,
      PERMISSIONS.STORE_CONFIG_WRITE,
    );
  }
  // 后厨大屏展示配置：同属收银动线设置，店长/经理与超管可改；改动后同店在线大屏即时生效
  const touchesKds =
    input.kdsAutoRotate !== undefined ||
    input.kdsRotateSeconds !== undefined ||
    input.kdsRotateOrder !== undefined ||
    input.kdsShowWaitTime !== undefined;
  if (touchesKds) {
    assertPermission(
      "无后厨大屏配置权限（需店长/经理或超管）",
      PERMISSIONS.POS_CASHIER_WRITE,
      PERMISSIONS.STORE_CONFIG_WRITE,
    );
  }
  const patch: Partial<StoreRow> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.address !== undefined) patch.address = input.address;
  if (input.phone !== undefined) patch.phone = input.phone;
  if (input.businessHours !== undefined) patch.businessHours = input.businessHours;
  if (input.latitude !== undefined) patch.latitude = toNumericCoordinate(input.latitude);
  if (input.longitude !== undefined) patch.longitude = toNumericCoordinate(input.longitude);
  if (input.kitchenPrintTiming !== undefined) patch.kitchenPrintTiming = input.kitchenPrintTiming;
  if (input.kdsAutoRotate !== undefined) patch.kdsAutoRotate = input.kdsAutoRotate;
  if (input.kdsRotateSeconds !== undefined) patch.kdsRotateSeconds = input.kdsRotateSeconds;
  if (input.kdsRotateOrder !== undefined) patch.kdsRotateOrder = input.kdsRotateOrder;
  if (input.kdsShowWaitTime !== undefined) patch.kdsShowWaitTime = input.kdsShowWaitTime;
  if (input.status !== undefined) patch.status = input.status;

  const nameChanged = input.name !== undefined && input.name !== current.name;
  const statusChanged = input.status !== undefined && input.status !== current.status;
  if (nameChanged || statusChanged) {
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(stores)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(stores.id, id))
        .returning();
      if (nameChanged || statusChanged) {
        await tx
          .update(orgUnits)
          .set({
            ...(nameChanged ? { name: input.name! } : {}),
            ...(statusChanged ? { status: input.status! } : {}),
            updatedAt: new Date(),
          })
          .where(eq(orgUnits.id, current.orgUnitId));
      }
      return row;
    });
    emitConsumerStoreUpdated(id);
    if (touchesKds) emitKdsConfigChanged(id);
    return toStore(updated!);
  }
  const updated = toStore((await storeRepo.updateById(id, patch))!);
  emitConsumerStoreUpdated(id);
  if (touchesKds) emitKdsConfigChanged(id);
  return updated;
}

/** 品牌层菜单变更影响所有营业门店：逐店通知在线顾客刷新菜单（无 Socket 连接时静默忽略） */
export async function notifyConsumerMenuChangedAllStores(): Promise<void> {
  const rows = await storeRepo.listAll();
  for (const row of rows) {
    if (row.status === "ACTIVE") emitConsumerMenuChanged(row.id);
  }
}

// ---------- 商品分类树（仅超管） ----------

export async function listCategories(): Promise<Category[]> {
  return (await categoryRepo.list()).map(toCategory);
}

export async function createCategory(input: CreateCategoryInput): Promise<Category> {
  requireStoreConfigWrite();
  if (input.parentId) {
    const parent = await categoryRepo.findById(input.parentId);
    if (!parent || parent.status === "DISABLED") {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "父分类不存在或已停用", 400);
    }
  }
  try {
    const row = await categoryRepo.insert({
      code: input.code,
      name: input.name,
      parentId: input.parentId ?? null,
      sortOrder: input.sortOrder,
      status: "ACTIVE",
    });
    await notifyConsumerMenuChangedAllStores();
    return toCategory(row);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "分类编码已存在", 409);
    }
    throw err;
  }
}

export async function updateCategory(id: string, input: UpdateCategoryInput): Promise<Category> {
  requireStoreConfigWrite();
  const row = await categoryRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "分类不存在", 404);
  const patch: Partial<CategoryRow> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;
  if (input.status !== undefined) patch.status = input.status;
  const updated = toCategory((await categoryRepo.updateById(id, patch)) ?? row);
  await notifyConsumerMenuChangedAllStores();
  return updated;
}

/** 删除分类：须无子分类、无商品挂靠，避免结构/数据悬空 */
export async function deleteCategory(id: string): Promise<void> {
  requireStoreConfigWrite();
  const row = await categoryRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "分类不存在", 404);
  if ((await categoryRepo.countChildren(id)) > 0) {
    throw new BusinessError(ERROR_CODES.CONFLICT, "该分类下还有子分类，请先删除子分类", 409);
  }
  if ((await categoryRepo.countGoods(id)) > 0) {
    throw new BusinessError(ERROR_CODES.CONFLICT, "该分类下还有商品，请先迁移商品", 409);
  }
  await categoryRepo.deleteById(id);
  await notifyConsumerMenuChangedAllStores();
}

// ---------- 品牌商品库（仅超管） ----------

export async function listGoods(query: ListGoodsQuery): Promise<{ list: Goods[]; total: number }> {
  const { rows, total } = await goodsRepo.list(query);
  return { list: rows.map(toGoods), total };
}

export async function createGoods(input: CreateGoodsInput): Promise<Goods> {
  requireStoreConfigWrite();
  if (input.categoryId) {
    const category = await categoryRepo.findById(input.categoryId);
    if (!category || category.status === "DISABLED") {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "所选分类不存在或已停用", 400);
    }
  }
  try {
    const row = await goodsRepo.insert({
      code: input.code,
      name: input.name,
      categoryId: input.categoryId ?? null,
      description: input.description ?? null,
      imageUrl: input.imageUrl ?? null,
      pricingType: input.pricingType,
      unit: input.unit,
      guidePrice: String(input.guidePrice),
      minPrice: String(input.minPrice),
      maxPrice: String(input.maxPrice),
      // 新建一律全网可售；PARTIAL 必须建完后再走 setGoodsScopes 配授权，杜绝「零授权半配置」
      distributionScope: "ALL",
      status: "ENABLED",
    });
    await notifyConsumerMenuChangedAllStores();
    return toGoods(row);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "商品编码已存在", 409);
    }
    throw err;
  }
}

export async function updateGoods(id: string, input: UpdateGoodsInput): Promise<Goods> {
  requireStoreConfigWrite();
  const row = await goodsRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "商品不存在", 404);
  if (input.categoryId) {
    const category = await categoryRepo.findById(input.categoryId);
    if (!category || category.status === "DISABLED") {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "所选分类不存在或已停用", 400);
    }
  }
  const patch: Partial<GoodsRow> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.categoryId !== undefined) patch.categoryId = input.categoryId;
  if (input.description !== undefined) patch.description = input.description;
  if (input.imageUrl !== undefined) patch.imageUrl = input.imageUrl;
  if (input.pricingType !== undefined) patch.pricingType = input.pricingType;
  if (input.unit !== undefined) patch.unit = input.unit;
  if (input.guidePrice !== undefined) patch.guidePrice = String(input.guidePrice);
  if (input.minPrice !== undefined) patch.minPrice = String(input.minPrice);
  if (input.maxPrice !== undefined) patch.maxPrice = String(input.maxPrice);
  // 分发策略不在本入口变更：统一走 setGoodsScopes，避免策略与授权列表各改各的而失配
  if (input.status !== undefined) patch.status = input.status;

  // 合并后校验范围仍成立（防止只改一端导致范围失效）
  const merged = { ...row, ...patch };
  const min = Number(merged.minPrice);
  const guide = Number(merged.guidePrice);
  const max = Number(merged.maxPrice);
  if (!(min <= guide && guide <= max)) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "价格范围须满足：下限 ≤ 指导价 ≤ 上限", 400);
  }
  const updated = (await goodsRepo.updateById(id, patch))!;

  // 品牌层停用：同步把该菜在所有门店的在售记录改为下架。
  // 只下不恢复——重新启用时是否恢复上架属门店意愿，不擅自越权。
  if (patch.status === "DISABLED") {
    await storeGoodsRepo.offSaleByGoods(id);
  }
  await notifyConsumerMenuChangedAllStores();
  return toGoods(updated);
}

// ---------- 菜品分发范围（仅超管） ----------

/** 取某菜品的分发配置：策略 + 例外列表 */
export async function getGoodsScopes(goodsId: string): Promise<GoodsScopesResult> {
  requireStoreConfigWrite();
  const goodsRow = await goodsRepo.findById(goodsId);
  if (!goodsRow) throw new BusinessError(ERROR_CODES.NOT_FOUND, "商品不存在", 404);
  const scopes = await goodsScopeRepo.listByGoods(goodsId);
  return {
    goodsId,
    distributionScope: goodsRow.distributionScope as GoodsScopesResult["distributionScope"],
    scopes: scopes.map(toGoodsScope),
  };
}

/**
 * 设置分发配置（全量替换）。ALL 时强制清空授权，避免残留配置在切回 PARTIAL 时误生效。
 * PARTIAL 时校验组织节点存在且非总部（总部即全网，作为授权节点语义含混）。
 */
export async function setGoodsScopes(goodsId: string, input: SetGoodsScopesInput): Promise<GoodsScopesResult> {
  requireStoreConfigWrite();
  const goodsRow = await goodsRepo.findById(goodsId);
  if (!goodsRow) throw new BusinessError(ERROR_CODES.NOT_FOUND, "商品不存在", 404);

  const values =
    input.distributionScope === "ALL"
      ? []
      : await Promise.all(
          input.orgUnitIds.map(async (orgUnitId) => {
            const unit = await orgUnitRepo.findById(orgUnitId);
            if (!unit) {
              throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "授权组织节点不存在", 400);
            }
            if (unit.type === "HQ") {
              throw new BusinessError(
                ERROR_CODES.VALIDATION_FAILED,
                "总部节点不可作为授权节点，请选区域或门店",
                400,
              );
            }
            return { goodsId, orgUnitId };
          }),
        );

  // 同一组织节点不可重复授权（schema 层未做去重，这里兜底并返回可读错误）
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value.orgUnitId)) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "同一组织节点不可重复授权", 400);
    }
    seen.add(value.orgUnitId);
  }

  // 失去资格的计算与联动下架都在 applyDistribution 事务内完成（新授权写入后重算），
  // 配合上架入口的 goods 行锁，彻底消除「撤销后仍能挂回在售」的并发窗口。
  await goodsScopeRepo.applyDistribution(goodsId, input.distributionScope, values);
  await notifyConsumerMenuChangedAllStores();
  return getGoodsScopes(goodsId);
}

/** 门店可上架菜品：该店可见、品牌层启用、且尚未上架 */
export async function listAvailableGoods(
  storeId: string,
  query: AvailableGoodsQuery,
): Promise<{ list: Goods[]; total: number }> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);

  const [ctx, candidates, alreadyAdded] = await Promise.all([
    buildStoreVisibilityContext(storeId),
    goodsRepo.listEnabledCandidates(query),
    storeGoodsRepo.listGoodsIdsByStore(storeId),
  ]);
  const visible = candidates
    .filter((goods) => isGoodsVisibleToStore(ctx, goods))
    .filter((goods) => !alreadyAdded.has(goods.id));
  const start = (query.page - 1) * query.pageSize;
  return {
    list: visible.slice(start, start + query.pageSize).map(toGoods),
    total: visible.length,
  };
}

// ---------- 门店菜品 ----------

/** 门店在售菜品列表（含价格），按数据范围限定到具体门店 */
export async function listStoreGoods(
  storeId: string,
  query: ListStoreGoodsQuery,
): Promise<{ list: StoreGoods[]; total: number }> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  const { rows, total } = await storeGoodsRepo.listByStore(storeId, query);
  return {
    list: rows.map((r) => toStoreGoods(r.storeGoods, r.goods)),
    total,
  };
}

/** 门店上架菜品：价格默认取指导价，须落在总部范围内 */
export async function addStoreGoods(storeId: string, input: CreateStoreGoodsInput): Promise<StoreGoods> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, storeId);

  const result = await db.transaction(async (tx) => {
    // 锁住品牌商品行：与分发配置的 UPDATE goods 互斥。锁拿到后读到的授权状态，
    // 在本次写入完成前不会被配置变更切换，消除「撤销后仍能挂回在售」的并发窗口。
    const [goodsRow] = await tx.select().from(goods).where(eq(goods.id, input.goodsId)).for("update");
    if (!goodsRow) throw new BusinessError(ERROR_CODES.NOT_FOUND, "商品不存在", 404);
    if (goodsRow.status === "DISABLED") {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "商品已在品牌层停用，不可上架", 400);
    }
    const ctx = await buildStoreVisibilityContext(storeId);
    if (!isGoodsVisibleToStore(ctx, goodsRow)) {
      throw new BusinessError(ERROR_CODES.FORBIDDEN, "该商品未分发到本店，不可上架", 403);
    }
    const price = input.price ?? Number(goodsRow.guidePrice);
    const min = Number(goodsRow.minPrice);
    const max = Number(goodsRow.maxPrice);
    if (price < min || price > max) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `售价须在总部价格范围 ${min.toFixed(2)} ~ ${max.toFixed(2)} 内`,
        400,
      );
    }
    const [existing] = await tx
      .select()
      .from(storeGoods)
      .where(and(eq(storeGoods.storeId, storeId), eq(storeGoods.goodsId, goodsRow.id)))
      .limit(1);
    if (existing) throw new BusinessError(ERROR_CODES.CONFLICT, "该商品已在本店上架", 409);
    try {
      const [row] = await tx
        .insert(storeGoods)
        .values({ storeId, goodsId: goodsRow.id, price: String(price), status: "ON_SALE" })
        .returning();
      return { row: row!, goods: goodsRow };
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BusinessError(ERROR_CODES.CONFLICT, "该商品已在本店上架", 409);
      }
      throw err;
    }
  });
  emitConsumerMenuChanged(storeId);
  return toStoreGoods(result.row, result.goods);
}

/** 门店改价 / 上下架：改价重新校验范围；在售态须持续满足售卖资格；财务只读 */
export async function updateStoreGoods(
  storeId: string,
  storeGoodsId: string,
  input: UpdateStoreGoodsInput,
): Promise<StoreGoods> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, storeId);
  // 字段级功能权限：改价 = menu:price:write（超管/店长/厨师长/副厨师长，不含经理）；
  // 只改 status（沽清/恢复在售）= menu:store:write 或 pos:floor:write——前厅报「卖完了」不该等店长。
  if (input.price !== undefined) {
    assertPermission("无门店菜品改价权限", PERMISSIONS.MENU_PRICE_WRITE);
  } else if (input.status !== undefined) {
    assertPermission(
      "无门店菜品上下架权限",
      PERMISSIONS.MENU_STORE_WRITE,
      PERMISSIONS.POS_FLOOR_WRITE,
    );
  }
  // 来源硬拦：门店菜品改价/上下架/沽清只允许超管（总部菜品管理员）或桌面端设备凭证，
  // web 登录令牌即使带权限码也 403（写入口唯一：收银台店长工作台 + 总部 web）。
  assertStoreMenuWriteSource();
  const operator = await currentOperator();

  const result = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(storeGoods)
      .where(eq(storeGoods.id, storeGoodsId))
      .limit(1);
    if (!current || current.storeId !== storeId) {
      throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店商品不存在", 404);
    }
    // 与分发配置变更互斥，保证资格判定读到的是稳定的授权状态
    const [goodsRow] = await tx.select().from(goods).where(eq(goods.id, current.goodsId)).for("update");
    if (!goodsRow) throw new BusinessError(ERROR_CODES.NOT_FOUND, "商品不存在", 404);

    // ON_SALE / SOLD_OUT 都是「在卖」状态（顾客端可见），必须持续满足品牌启用 + 分发可见。
    // 显式上架失败提示「不可上架」；仅改价被拦提示「已失去资格」，业务语义要对得上动作。
    const targetStatus = input.status ?? current.status;
    if (targetStatus === "ON_SALE" || targetStatus === "SOLD_OUT") {
      const ctx = await buildStoreVisibilityContext(storeId);
      if (!isGoodsSellableByStore(ctx, goodsRow)) {
        const relisting = input.status !== undefined;
        if (goodsRow.status === "DISABLED") {
          throw new BusinessError(
            ERROR_CODES.VALIDATION_FAILED,
            relisting ? "商品已在品牌层停用，不可上架" : "商品已在品牌层停用，已失去售卖资格，请联系总部",
            400,
          );
        }
        throw new BusinessError(
          ERROR_CODES.FORBIDDEN,
          relisting ? "该商品未分发到本店，不可上架" : "该商品已失去本店售卖资格，请联系总部恢复",
          403,
        );
      }
    }

    const patch: Partial<StoreGoodsRow> = {};
    if (input.status !== undefined) patch.status = input.status;
    if (input.price !== undefined) {
      const min = Number(goodsRow.minPrice);
      const max = Number(goodsRow.maxPrice);
      if (input.price < min || input.price > max) {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          `售价须在总部价格范围 ${min.toFixed(2)} ~ ${max.toFixed(2)} 内`,
          400,
        );
      }
      patch.price = String(input.price);
    }
    const [updated] = await tx
      .update(storeGoods)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(storeGoods.id, storeGoodsId))
      .returning();

    // 操作日志（与业务写同事务）：改价与沽清/售罄/上下架都是对外可见的价格/售卖状态变化，必须留痕。
    // 两类动作分别登记：同时传 price+status 时记两条，语义清楚、审计可分别检索。
    const label = goodsRow ? `${goodsRow.name}` : storeGoodsId;
    if (input.price !== undefined && Number(input.price) !== Number(current.price)) {
      await recordOperationLogTx(tx, {
        storeId,
        action: "PRICE_CHANGE",
        targetType: "STORE_GOODS",
        targetId: storeGoodsId,
        targetLabel: label,
        before: { price: Number(current.price) },
        after: { price: Number(input.price) },
        reason: null,
        operatorId: operator.id,
        operatorName: operator.name,
      });
    }
    if (input.status !== undefined && input.status !== current.status) {
      await recordOperationLogTx(tx, {
        storeId,
        action: "ITEM_STATUS_CHANGE",
        targetType: "STORE_GOODS",
        targetId: storeGoodsId,
        targetLabel: label,
        before: { status: current.status },
        after: { status: input.status },
        reason: null,
        operatorId: operator.id,
        operatorName: operator.name,
      });
    }
    return { updated: updated!, goods: goodsRow };
  });
  // 顾客端菜单实时失效通知（Best-Effort：推送失败不影响改价/沽清结果）
  emitConsumerMenuChanged(storeId);
  // 带上 goods 才能按品牌层最新价格范围算出 priceOutOfRange，避免返回值恒为 false
  return toStoreGoods(result.updated, result.goods);
}


// ---------- 桌台档案（管理端配置，桌面端/扫码只读消费） ----------

function toDiningTable(row: DiningTableRow): DiningTable {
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

/** 桌台列表：读按数据范围（登录即可，范围外 403）；桌面端桌图与扫码点餐共用 */
export async function listDiningTables(storeId: string): Promise<DiningTable[]> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  const rows = await diningTableRepo.listByStore(storeId);
  return rows.map(toDiningTable);
}

/** 新增桌台：写门槛由路由 requirePermission(TABLE_CONFIG_WRITE) + store.scope 双重把关 */
export async function createDiningTable(
  storeId: string,
  input: CreateDiningTableInput,
): Promise<DiningTable> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, storeId);
  const store = await storeRepo.findById(storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);

  try {
    const row = await diningTableRepo.insert({
      storeId,
      name: input.name,
      zone: input.zone?.trim() ? input.zone.trim() : null,
      capacity: input.capacity,
      status: input.status,
      sortOrder: input.sortOrder,
    });
    return toDiningTable(row);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, `桌台「${input.name}」在本店已存在`, 409);
    }
    throw err;
  }
}

/** 修改桌台：名称同店唯一；停用只影响新开台，不影响进行中的会话 */
export async function updateDiningTable(
  id: string,
  input: UpdateDiningTableInput,
): Promise<DiningTable> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  const current = await diningTableRepo.findById(id);
  if (!current) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台不存在", 404);
  assertStoreInScope(scope, current.storeId);

  const patch: Partial<DiningTableRow> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.zone !== undefined) patch.zone = input.zone?.trim() ? input.zone.trim() : null;
  if (input.capacity !== undefined) patch.capacity = input.capacity;
  if (input.status !== undefined) patch.status = input.status;
  if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;

  try {
    const row = await diningTableRepo.updateById(id, patch);
    if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台不存在", 404);
    return toDiningTable(row);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, `桌台「${input.name ?? current.name}」在本店已存在`, 409);
    }
    throw err;
  }
}
