/** store controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { page, success } from "../../core/response/index.js";
import {
  createDishSchema,
  createOrgUnitSchema,
  createStoreDishSchema,
  createStoreSchema,
  listDishesQuerySchema,
  listStoreDishesQuerySchema,
  updateDishSchema,
  updateOrgUnitSchema,
  updateStoreDishSchema,
  updateStoreSchema,
} from "./store.schema.js";
import {
  addStoreDish,
  createDish,
  createOrgUnit,
  createStore,
  getOrgSubtree,
  getStore,
  listDishes,
  listOrgUnits,
  listStoreDishes,
  listStores,
  updateDish,
  updateOrgUnit,
  updateStore,
  updateStoreDish,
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

// ---------- 菜品库（品牌层） ----------

export async function listDishesHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listDishes(listDishesQuerySchema.parse(req.query));
  page(res, list, total);
}

export async function createDishHandler(req: Request, res: Response): Promise<void> {
  success(res, await createDish(createDishSchema.parse(req.body)), 201);
}

export async function updateDishHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateDish(String(req.params.id), updateDishSchema.parse(req.body)));
}

// ---------- 门店菜品 ----------

export async function listStoreDishesHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listStoreDishes(
    String(req.params.storeId),
    listStoreDishesQuerySchema.parse(req.query),
  );
  page(res, list, total);
}

export async function addStoreDishHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await addStoreDish(String(req.params.storeId), createStoreDishSchema.parse(req.body)),
    201,
  );
}

export async function updateStoreDishHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await updateStoreDish(
      String(req.params.storeId),
      String(req.params.dishId),
      updateStoreDishSchema.parse(req.body),
    ),
  );
}
