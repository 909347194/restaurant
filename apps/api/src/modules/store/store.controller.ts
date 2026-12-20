/** store controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { rollbackStoreConsumerSettingsSchema, updateStoreConsumerSettingsSchema } from "@restaurant/shared";
import { page, success } from "../../core/response/index.js";
import {
  getStoreConsumerSettings,
  listConsumerSettingsRevisions,
  listStoreConsumerSettings,
  rollbackStoreConsumerSettings,
  updateStoreConsumerSettings,
} from "../consumer/consumer.index.js";
import {
  availableGoodsQuerySchema,
  createCategorySchema,
  createGoodsSchema,
  createOrgUnitSchema,
  createDiningTableSchema,
  createStoreGoodsSchema,
  createStoreSchema,
  listGoodsQuerySchema,
  listStoreGoodsQuerySchema,
  setGoodsScopesSchema,
  updateCategorySchema,
  updateGoodsSchema,
  updateOrgUnitSchema,
  updateDiningTableSchema,
  updateStoreGoodsSchema,
  updateStoreSchema,
} from "./store.schema.js";
import {
  addStoreGoods,
  createCategory,
  createGoods,
  createOrgUnit,
  createDiningTable,
  createStore,
  getGoodsScopes,
  getOrgSubtree,
  getStore,
  listAvailableGoods,
  listCategories,
  listDiningTables,
  listGoods,
  listOrgUnits,
  listStoreGoods,
  listStores,
  setGoodsScopes,
  updateCategory,
  updateDiningTable,
  deleteCategory,
  updateGoods,
  updateOrgUnit,
  updateStore,
  updateStoreGoods,
} from "./store.service.js";

// ---------- 组织树 ----------

export async function listOrgUnitsHandler(_req: Request, res: Response): Promise<void> {
  success(res, await listOrgUnits());
}

export async function getOrgSubtreeHandler(req: Request, res: Response): Promise<void> {
  success(res, await getOrgSubtree(String(req.params.id)));
}

export async function createOrgUnitHandler(req: Request, res: Response): Promise<void> {
  success(res, await createOrgUnit(createOrgUnitSchema.parse(req.body)), 201);
}

export async function updateOrgUnitHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateOrgUnit(String(req.params.id), updateOrgUnitSchema.parse(req.body)));
}

// ---------- 门店 ----------

export async function listStoresHandler(_req: Request, res: Response): Promise<void> {
  success(res, await listStores());
}

export async function getStoreHandler(req: Request, res: Response): Promise<void> {
  success(res, await getStore(String(req.params.id)));
}

export async function createStoreHandler(req: Request, res: Response): Promise<void> {
  success(res, await createStore(createStoreSchema.parse(req.body)), 201);
}

export async function updateStoreHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateStore(String(req.params.id), updateStoreSchema.parse(req.body)));
}

/** 门店级顾客扫码点单配置：读按数据范围；写由 service 做可写范围 + 字段级权限（总部品牌 / 门店快捷开关） */
export async function getStoreConsumerSettingsHandler(req: Request, res: Response): Promise<void> {
  success(res, await getStoreConsumerSettings(String(req.params.storeId)));
}

/** 总部概览：数据范围内全部门店的顾客配置 */
export async function listStoreConsumerSettingsHandler(_req: Request, res: Response): Promise<void> {
  success(res, await listStoreConsumerSettings());
}

export async function updateStoreConsumerSettingsHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await updateStoreConsumerSettings(
      String(req.params.storeId),
      updateStoreConsumerSettingsSchema.parse(req.body),
    ),
  );
}

export async function listConsumerSettingsRevisionsHandler(req: Request, res: Response): Promise<void> {
  success(res, await listConsumerSettingsRevisions(String(req.params.storeId)));
}

export async function rollbackStoreConsumerSettingsHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await rollbackStoreConsumerSettings(
      String(req.params.storeId),
      rollbackStoreConsumerSettingsSchema.parse(req.body),
    ),
  );
}

// ---------- 商品分类树 ----------

export async function listCategoriesHandler(_req: Request, res: Response): Promise<void> {
  success(res, await listCategories());
}

export async function createCategoryHandler(req: Request, res: Response): Promise<void> {
  success(res, await createCategory(createCategorySchema.parse(req.body)), 201);
}

export async function updateCategoryHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateCategory(String(req.params.id), updateCategorySchema.parse(req.body)));
}

export async function deleteCategoryHandler(req: Request, res: Response): Promise<void> {
  await deleteCategory(String(req.params.id));
  success(res, null);
}

// ---------- 品牌商品库（品牌层） ----------

export async function listGoodsHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listGoods(listGoodsQuerySchema.parse(req.query));
  page(res, list, total);
}

export async function createGoodsHandler(req: Request, res: Response): Promise<void> {
  success(res, await createGoods(createGoodsSchema.parse(req.body)), 201);
}

export async function updateGoodsHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateGoods(String(req.params.id), updateGoodsSchema.parse(req.body)));
}

// ---------- 菜品分发范围（仅超管配置，service 内二次校验） ----------

export async function getGoodsScopesHandler(req: Request, res: Response): Promise<void> {
  success(res, await getGoodsScopes(String(req.params.goodsId)));
}

export async function setGoodsScopesHandler(req: Request, res: Response): Promise<void> {
  success(res, await setGoodsScopes(String(req.params.goodsId), setGoodsScopesSchema.parse(req.body)));
}

// ---------- 门店菜品 ----------

export async function listAvailableGoodsHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listAvailableGoods(
    String(req.params.storeId),
    availableGoodsQuerySchema.parse(req.query),
  );
  page(res, list, total);
}

export async function listStoreGoodsHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listStoreGoods(
    String(req.params.storeId),
    listStoreGoodsQuerySchema.parse(req.query),
  );
  page(res, list, total);
}

export async function addStoreGoodsHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await addStoreGoods(String(req.params.storeId), createStoreGoodsSchema.parse(req.body)),
    201,
  );
}

export async function updateStoreGoodsHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await updateStoreGoods(
      String(req.params.storeId),
      String(req.params.goodsId),
      updateStoreGoodsSchema.parse(req.body),
    ),
  );
}

// ---------- 桌台档案 ----------

export async function listDiningTablesHandler(req: Request, res: Response): Promise<void> {
  success(res, await listDiningTables(String(req.params.storeId)));
}

export async function createDiningTableHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await createDiningTable(String(req.params.storeId), createDiningTableSchema.parse(req.body)),
    201,
  );
}

export async function updateDiningTableHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateDiningTable(String(req.params.id), updateDiningTableSchema.parse(req.body)));
}
