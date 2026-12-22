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
  requireStoreMenuWrite,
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

// 品牌层档案原文（含内部配方与 AI 草稿）：仅超管编辑用；只读消费者走 facts 出口。
dishRouter.get("/goods/:goodsId/profile", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), getBrandProfileHandler);
dishRouter.put("/goods/:goodsId/profile", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), upsertBrandProfileHandler);
dishRouter.post("/goods/:goodsId/review", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), reviewBrandProfileHandler);
// 事实出口：任何登录工号可读；未发布 data=null。
dishRouter.get("/goods/:goodsId/facts", getDishFactsHandler);

// 门店层经营信息：读按数据范围；写需 MENU_STORE_WRITE ∧（超管 ∨ 桌面端设备凭证，硬拦 web 写）+ service 锁本店。
dishRouter.get("/stores/:storeId/goods", listStoreProfilesHandler);
dishRouter.get("/stores/:storeId/goods/:goodsId/profile", getStoreProfileHandler);
dishRouter.put(
  "/stores/:storeId/goods/:goodsId/profile",
  requireStoreMenuWrite(PERMISSIONS.MENU_STORE_WRITE),
  upsertStoreProfileHandler,
);
