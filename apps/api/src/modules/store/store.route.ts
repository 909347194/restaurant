/** store route：只做路径映射；全部挂在 authenticate + requirePasswordChanged 之后。 */
import { Router } from "express";
import { PAGE_ACCESS, ROLE_CODES } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requireRoles } from "../auth/auth.middleware.js";
import {
  createDiningTableHandler,
  deleteDiningTableHandler,
  listDiningTablesHandler,
  updateDiningTableHandler,
} from "./dining-table.controller.js";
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
  createGoodsHandler,
  createOrgUnitHandler,
  createStoreHandler,
  deleteCategoryHandler,
  getGoodsScopesHandler,
  getOrgSubtreeHandler,
  getStoreHandler,
  listAvailableGoodsHandler,
  listCategoriesHandler,
  listGoodsHandler,
  listOrgUnitsHandler,
  listStoreGoodsHandler,
  listStoresHandler,
  setGoodsScopesHandler,
  updateCategoryHandler,
  updateGoodsHandler,
  updateOrgUnitHandler,
  updateStoreGoodsHandler,
  updateStoreHandler,
} from "./store.controller.js";

export const storeRouter: Router = Router();
storeRouter.use(authenticate, requirePasswordChanged);

// 组织树（配置态：仅超管写，读开放给登录用户）
storeRouter.get("/org-units", listOrgUnitsHandler);
storeRouter.get("/org-units/:id/subtree", getOrgSubtreeHandler);
storeRouter.post("/org-units", requireRoles(ROLE_CODES.SUPER_ADMIN), createOrgUnitHandler);
storeRouter.patch("/org-units/:id", requireRoles(ROLE_CODES.SUPER_ADMIN), updateOrgUnitHandler);

// 门店（读按数据范围，写按权限）
storeRouter.get("/stores", listStoresHandler);
storeRouter.get("/stores/:id", getStoreHandler);
storeRouter.post("/stores", createStoreHandler);
storeRouter.patch("/stores/:id", updateStoreHandler);

// 商品分类树（配置态：仅超管写，读开放给登录用户）
storeRouter.get("/categories", listCategoriesHandler);
storeRouter.post("/categories", requireRoles(ROLE_CODES.SUPER_ADMIN), createCategoryHandler);
storeRouter.patch("/categories/:id", requireRoles(ROLE_CODES.SUPER_ADMIN), updateCategoryHandler);
storeRouter.delete("/categories/:id", requireRoles(ROLE_CODES.SUPER_ADMIN), deleteCategoryHandler);

// 品牌商品库（总部维护：仅超管）
storeRouter.get("/goods", listGoodsHandler);
storeRouter.post("/goods", requireRoles(ROLE_CODES.SUPER_ADMIN), createGoodsHandler);
storeRouter.patch("/goods/:id", requireRoles(ROLE_CODES.SUPER_ADMIN), updateGoodsHandler);

// 菜品分发范围（仅超管配置；service 内二次校验）
storeRouter.get("/goods/:goodsId/scopes", requireRoles(ROLE_CODES.SUPER_ADMIN), getGoodsScopesHandler);
storeRouter.put("/goods/:goodsId/scopes", requireRoles(ROLE_CODES.SUPER_ADMIN), setGoodsScopesHandler);

// 商品规格 SKU（读开放给登录用户用于下单；写仅超管）
storeRouter.get("/goods/:goodsId/skus", listSkusHandler);
storeRouter.post("/goods/:goodsId/skus", requireRoles(ROLE_CODES.SUPER_ADMIN), createSkuHandler);
storeRouter.patch("/skus/:id", requireRoles(ROLE_CODES.SUPER_ADMIN), updateSkuHandler);
storeRouter.delete("/skus/:id", requireRoles(ROLE_CODES.SUPER_ADMIN), deleteSkuHandler);

// 选项组 / 选项（读开放用于下单；写仅超管）
storeRouter.get("/goods/:goodsId/option-groups", listGroupsHandler);
storeRouter.post("/goods/:goodsId/option-groups", requireRoles(ROLE_CODES.SUPER_ADMIN), createGroupHandler);
storeRouter.patch("/option-groups/:id", requireRoles(ROLE_CODES.SUPER_ADMIN), updateGroupHandler);
storeRouter.delete("/option-groups/:id", requireRoles(ROLE_CODES.SUPER_ADMIN), deleteGroupHandler);
storeRouter.post("/option-groups/:groupId/options", requireRoles(ROLE_CODES.SUPER_ADMIN), createOptionHandler);
storeRouter.patch("/options/:id", requireRoles(ROLE_CODES.SUPER_ADMIN), updateOptionHandler);
storeRouter.delete("/options/:id", requireRoles(ROLE_CODES.SUPER_ADMIN), deleteOptionHandler);

// 门店菜品（某店在售菜单 / 改价 / 上下架）
// 可上架菜品须放在 /:storeId/goods 之前，避免被动态段吃掉
storeRouter.get("/stores/:storeId/available-goods", listAvailableGoodsHandler);
storeRouter.get("/stores/:storeId/goods", listStoreGoodsHandler);
storeRouter.post("/stores/:storeId/goods", addStoreGoodsHandler);
storeRouter.patch("/stores/:storeId/goods/:goodsId", updateStoreGoodsHandler);

// 桌台档案：读供 desktop 开台消费（登录即可 + scope 过滤，无静态角色门槛）；
// 写为店外管理配置动作，仅超管 + 店长（PAGE_ACCESS.diningTables），service 内二次校验范围。
storeRouter.get("/stores/:storeId/tables", listDiningTablesHandler);
storeRouter.post(
  "/stores/:storeId/tables",
  requireRoles(...PAGE_ACCESS.diningTables),
  createDiningTableHandler,
);
storeRouter.patch("/tables/:id", requireRoles(...PAGE_ACCESS.diningTables), updateDiningTableHandler);
storeRouter.delete("/tables/:id", requireRoles(...PAGE_ACCESS.diningTables), deleteDiningTableHandler);
