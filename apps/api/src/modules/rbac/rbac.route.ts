/**
 * rbac route：权限配置读写（运行时有效权限集由两张表计算并缓存）。
 * 权限本身是"超管才能改的配置"，写门槛用 store:config:write（超管全局配置权限码），
 * 与其它总部配置接口同源；读同门槛（配置含继承边与全部权限码，对外只给超管看）。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import {
  authenticate,
  requirePasswordChanged,
  requirePermission,
} from "../auth/auth.middleware.js";
import {
  getRbacConfigHandler,
  listPermissionExceptionsHandler,
  previewScopeHandler,
  resetRbacConfigHandler,
  rolePermissionsHandler,
  setRoleInheritsHandler,
  setRolePermissionsHandler,
} from "./rbac.controller.js";

export const rbacRouter: Router = Router();
rbacRouter.use(authenticate, requirePasswordChanged);

rbacRouter.get("/config", requirePermission(PERMISSIONS.STORE_CONFIG_WRITE), getRbacConfigHandler);
rbacRouter.get(
  "/scope-preview",
  requirePermission(PERMISSIONS.STORE_CONFIG_WRITE),
  previewScopeHandler,
);
rbacRouter.put(
  "/roles/:role/permissions",
  requirePermission(PERMISSIONS.STORE_CONFIG_WRITE),
  setRolePermissionsHandler,
);
rbacRouter.put(
  "/roles/:role/inherits",
  requirePermission(PERMISSIONS.STORE_CONFIG_WRITE),
  setRoleInheritsHandler,
);
rbacRouter.post(
  "/reset",
  requirePermission(PERMISSIONS.STORE_CONFIG_WRITE),
  resetRbacConfigHandler,
);
rbacRouter.post(
  "/role-permissions",
  requirePermission(PERMISSIONS.STORE_CONFIG_WRITE),
  rolePermissionsHandler,
);
rbacRouter.get(
  "/overrides",
  requirePermission(PERMISSIONS.STORE_CONFIG_WRITE),
  listPermissionExceptionsHandler,
);
