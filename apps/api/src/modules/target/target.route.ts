/**
 * target route：前缀 /api/v1/targets。
 * 门店月度目标（营收 / 食材率 / 人工率 / 净利）：总部财务与超管维护（target:manage）；
 * 只返回数据范围内已设目标的门店行，越店 403。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requirePermission } from "../auth/auth.middleware.js";
import { deleteTargetHandler, listTargetsHandler, upsertTargetHandler } from "./target.controller.js";

export const targetRouter: Router = Router();
targetRouter.use(authenticate, requirePasswordChanged, requirePermission(PERMISSIONS.TARGET_MANAGE));

targetRouter.get("/", listTargetsHandler);
targetRouter.put("/", upsertTargetHandler);
targetRouter.delete("/:id", deleteTargetHandler);
