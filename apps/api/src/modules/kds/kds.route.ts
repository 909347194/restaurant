/**
 * kds route：独立前缀 /api/v1/kds；只做路径映射，不写逻辑。
 *
 * 权限分层（与全仓 RBAC 原则一致）：
 * - 功能权限：route 层用 requirePermission(KDS_ACCESS) 集中声明——KDS 信息可公开，
 *   任何登录工号（含财务）都授予本码，但未登录/已禁用工号仍拦在门外；
 * - 数据范围：service 层 listTickets 用 resolveStoreScope + assertStoreInScope 兜底——
 *   门店员工看本店、超管/财务看全部（财务白名单则看白名单），两处职责不重叠。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requirePermission } from "../auth/auth.middleware.js";
import { getKdsConfigHandler, listTicketsHandler } from "./kds.controller.js";

export const kdsRouter: Router = Router();
kdsRouter.use(authenticate, requirePasswordChanged);

kdsRouter.get("/tickets", requirePermission(PERMISSIONS.KDS_ACCESS), listTicketsHandler);
kdsRouter.get("/config", requirePermission(PERMISSIONS.KDS_ACCESS), getKdsConfigHandler);
