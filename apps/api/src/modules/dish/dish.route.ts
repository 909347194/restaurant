/**
 * dish route：只做路径映射与功能权限门槛。
 * 全部挂在 authenticate + requirePasswordChanged 之后；功能权限在 route 声明，数据范围在 service 强制。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import {
  authenticate,
  requirePasswordChanged,
  requirePermission,
} from "../auth/auth.middleware.js";
import {
  getBrandProfileHandler,
  getDishFactsHandler,
  getStoreProfileHandler,
  listStoreProfilesHandler,
  reviewBrandProfileHandler,
  upsertBrandProfileHandler,
  upsertStoreProfileHandler,
} from "./dish.controller.js";

export const dishRouter: Router = Router();
dishRouter.use(authenticate, requirePasswordChanged);

// 品牌层事实：读开放给登录用户（管理端编辑用），写/审核仅超管。
dishRouter.get("/goods/:goodsId/profile", getBrandProfileHandler);
dishRouter.put("/goods/:goodsId/profile", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), upsertBrandProfileHandler);
dishRouter.post("/goods/:goodsId/review", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), reviewBrandProfileHandler);
// 事实出口：任何登录工号可读；未发布 data=null。
dishRouter.get("/goods/:goodsId/facts", getDishFactsHandler);

// 门店层经营信息：读按数据范围；写需 MENU_STORE_WRITE + service 锁本店。
dishRouter.get("/stores/:storeId/goods", listStoreProfilesHandler);
dishRouter.get("/stores/:storeId/goods/:goodsId/profile", getStoreProfileHandler);
dishRouter.put(
  "/stores/:storeId/goods/:goodsId/profile",
  requirePermission(PERMISSIONS.MENU_STORE_WRITE),
  upsertStoreProfileHandler,
);
