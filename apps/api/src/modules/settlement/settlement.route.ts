/**
 * settlement route：独立前缀 /api/v1/settlements；挂在 authenticate + requirePasswordChanged 之后。
 * 店外管理端能力：读（列表/详情）门槛 dailySettlementRead（含财务），
 * 写（锁定/反结）门槛 dailySettlement（超管 + 店长）。数据范围由 service 二次校验。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import { authenticate, requirePasswordChanged, requirePermission } from "../auth/auth.middleware.js";
import {
  getSettlementHandler,
  listSettlementsHandler,
  lockSettlementHandler,
  unlockSettlementHandler,
} from "./settlement.controller.js";

export const settlementRouter: Router = Router();
settlementRouter.use(authenticate, requirePasswordChanged);

// 读：财务可核对
settlementRouter.get("/", requirePermission(PERMISSIONS.SETTLEMENT_READ), listSettlementsHandler);
settlementRouter.get("/:id", requirePermission(PERMISSIONS.SETTLEMENT_READ), getSettlementHandler);

// 写：资金闸门，仅超管 + 店长
settlementRouter.post("/lock", requirePermission(PERMISSIONS.SETTLEMENT_LOCK), lockSettlementHandler);
settlementRouter.post(
  "/:id/unlock",
  requirePermission(PERMISSIONS.SETTLEMENT_LOCK),
  unlockSettlementHandler,
);
