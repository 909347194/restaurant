/** store route：只做路径映射；全部挂在 authenticate + requirePasswordChanged 之后。 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import {
  authenticate,
  requirePasswordChanged,
  requirePermission,
  requireStoreMenuWrite,
} from "../auth/auth.middleware.js";
import {
  createOptionHandler,
  createGroupHandler,
  createSkuHandler,
  deleteGroupHandler,
  deleteOptionHandler,
  deleteSkuHandler,
  listGroupsHandler,
  listSkusHandler,
  updateGroupHandler,
  updateOptionHandler,
  updateSkuHandler,
} from "./goods-option.controller.js";
import {
  addStoreGoodsHandler,
  createCategoryHandler,
  createDiningTableHandler,
  createGoodsHandler,
  createOrgUnitHandler,
  createStoreHandler,
  deleteCategoryHandler,
  getGoodsScopesHandler,
  getOrgSubtreeHandler,
  getStoreHandler,
  getStoreConsumerSettingsHandler,
  listAvailableGoodsHandler,
  listConsumerSettingsRevisionsHandler,
  listStoreConsumerSettingsHandler,
  listCategoriesHandler,
  listDiningTablesHandler,
  listGoodsHandler,
  listOrgUnitsHandler,
  listStoreGoodsHandler,
  listStoresHandler,
  rollbackStoreConsumerSettingsHandler,
  setGoodsScopesHandler,
  updateCategoryHandler,
  updateDiningTableHandler,
  updateGoodsHandler,
  updateOrgUnitHandler,
  updateStoreGoodsHandler,
  updateStoreHandler,
  updateStoreConsumerSettingsHandler,
} from "./store.controller.js";

export const storeRouter: Router = Router();
storeRouter.use(authenticate, requirePasswordChanged);

// 组织树（配置态：仅超管写，读开放给登录用户）
storeRouter.get("/org-units", listOrgUnitsHandler);
storeRouter.get("/org-units/:id/subtree", getOrgSubtreeHandler);
storeRouter.post("/org-units", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), createOrgUnitHandler);
storeRouter.patch("/org-units/:id", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), updateOrgUnitHandler);

// 门店（读按数据范围，写按权限）
storeRouter.get("/stores", listStoresHandler);
// 顾客配置概览须排在 /stores/:id 之前，避免被动态段吃掉
storeRouter.get("/stores/consumer-settings", listStoreConsumerSettingsHandler);
storeRouter.get("/stores/:id", getStoreHandler);
storeRouter.post("/stores", createStoreHandler);
storeRouter.patch("/stores/:id", updateStoreHandler);
// 门店级顾客扫码点单配置（读：数据范围内；写：总部全量 / 店长经理运营开关，service 做字段级权限并留痕）
storeRouter.get("/stores/:storeId/consumer-settings", getStoreConsumerSettingsHandler);
storeRouter.patch("/stores/:storeId/consumer-settings", updateStoreConsumerSettingsHandler);
storeRouter.get("/stores/:storeId/consumer-settings/revisions", listConsumerSettingsRevisionsHandler);
storeRouter.post("/stores/:storeId/consumer-settings/rollback", rollbackStoreConsumerSettingsHandler);

// 商品分类树（配置态：仅超管写，读开放给登录用户）
storeRouter.get("/categories", listCategoriesHandler);
storeRouter.post("/categories", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), createCategoryHandler);
storeRouter.patch("/categories/:id", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), updateCategoryHandler);
storeRouter.delete("/categories/:id", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), deleteCategoryHandler);

// 品牌商品库（总部维护：仅超管）
storeRouter.get("/goods", listGoodsHandler);
storeRouter.post("/goods", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), createGoodsHandler);
storeRouter.patch("/goods/:id", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), updateGoodsHandler);

// 菜品分发范围（仅超管配置；service 内二次校验）
storeRouter.get("/goods/:goodsId/scopes", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), getGoodsScopesHandler);
storeRouter.put("/goods/:goodsId/scopes", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), setGoodsScopesHandler);

// 商品规格 SKU（读开放给登录用户用于下单；写仅超管）
storeRouter.get("/goods/:goodsId/skus", listSkusHandler);
storeRouter.post("/goods/:goodsId/skus", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), createSkuHandler);
storeRouter.patch("/skus/:id", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), updateSkuHandler);
storeRouter.delete("/skus/:id", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), deleteSkuHandler);

// 选项组 / 选项（读开放用于下单；写仅超管）
storeRouter.get("/goods/:goodsId/option-groups", listGroupsHandler);
storeRouter.post("/goods/:goodsId/option-groups", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), createGroupHandler);
storeRouter.patch("/option-groups/:id", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), updateGroupHandler);
storeRouter.delete("/option-groups/:id", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), deleteGroupHandler);
storeRouter.post("/option-groups/:groupId/options", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), createOptionHandler);
storeRouter.patch("/options/:id", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), updateOptionHandler);
storeRouter.delete("/options/:id", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), deleteOptionHandler);

// 门店菜品（某店在售菜单 / 改价 / 上下架）
// 可上架菜品须放在 /:storeId/goods 之前，避免被动态段吃掉
// 读：登录即用、按 store.scope 数据范围过滤；上架：menu:store:write ∧（超管 ∨ 桌面端设备凭证）——
// 硬拦 web 门店菜品写入（写入口唯一：收银台店长工作台 + 总部菜品管理员 web）。
// PATCH 不设整条路由门槛：沽清要留给前厅（pos:floor:write），改价在 service 里按
// menu:price:write 做字段级拦截——两者权限不同；来源断言在 service 内统一做。
storeRouter.get("/stores/:storeId/available-goods", listAvailableGoodsHandler);
storeRouter.get("/stores/:storeId/goods", listStoreGoodsHandler);
storeRouter.post(
  "/stores/:storeId/goods",
  requireStoreMenuWrite(PERMISSIONS.MENU_STORE_WRITE),
  addStoreGoodsHandler,
);
storeRouter.patch("/stores/:storeId/goods/:goodsId", updateStoreGoodsHandler);

// 桌台档案（管理端配置：写门槛 PAGE_ACCESS.diningTables + store.scope；读登录即用、按数据范围过滤）
// 桌面端桌图与扫码点餐只读消费同一份档案，不各自维护
storeRouter.get("/stores/:storeId/tables", listDiningTablesHandler);
storeRouter.post(
  "/stores/:storeId/tables",
  requirePermission(PERMISSIONS.TABLE_CONFIG_WRITE),
  createDiningTableHandler,
);
storeRouter.patch(
  "/tables/:id",
  requirePermission(PERMISSIONS.TABLE_CONFIG_WRITE),
  updateDiningTableHandler,
);
