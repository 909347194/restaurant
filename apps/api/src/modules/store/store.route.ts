/** store route：只做路径映射；全部挂在 authenticate + requirePasswordChanged 之后。 */
import { Router } from "express";
import { ROLE_CODES } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requireRoles } from "../auth/auth.middleware.js";
import {
  addStoreDishHandler,
  createDishHandler,
  createOrgUnitHandler,
  createStoreHandler,
  getOrgSubtreeHandler,
  getStoreHandler,
  listDishesHandler,
  listOrgUnitsHandler,
  listStoreDishesHandler,
  listStoresHandler,
  updateDishHandler,
  updateOrgUnitHandler,
  updateStoreDishHandler,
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

// 品牌菜品库（总部维护：仅超管）
storeRouter.get("/dishes", listDishesHandler);
storeRouter.post("/dishes", requireRoles(ROLE_CODES.SUPER_ADMIN), createDishHandler);
storeRouter.patch("/dishes/:id", requireRoles(ROLE_CODES.SUPER_ADMIN), updateDishHandler);

// 门店菜品（某店在售菜单 / 改价 / 上下架）
storeRouter.get("/stores/:storeId/dishes", listStoreDishesHandler);
storeRouter.post("/stores/:storeId/dishes", addStoreDishHandler);
storeRouter.patch("/stores/:storeId/dishes/:dishId", updateStoreDishHandler);
