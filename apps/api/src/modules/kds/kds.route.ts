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
import { authenticateKdsOrEmbed } from "./kds-embed.auth.js";
import {
  exchangeKdsEmbedTicketHandler,
  getKdsConfigHandler,
  issueKdsEmbedTicketHandler,
  listTicketsHandler,
} from "./kds.controller.js";

export const kdsRouter: Router = Router();

// 公开兑换入口：唯一一个不挂员工鉴权的 KDS 接口（票据一次性 + IP 限流，见 service）
kdsRouter.post("/embed-session", exchangeKdsEmbedTicketHandler);

// App 申请内嵌看板换票：必须员工登录 + 已改密 + KDS 功能权限（门店范围在 service 校验）
kdsRouter.post(
  "/embed-ticket",
  authenticate,
  requirePasswordChanged,
  requirePermission(PERMISSIONS.KDS_ACCESS),
  issueKdsEmbedTicketHandler,
);

// 只读查询：员工登录态或 App 内嵌看板只读令牌（后者仅 KDS_ACCESS + 锁本店）
kdsRouter.get(
  "/tickets",
  authenticateKdsOrEmbed,
  requirePasswordChanged,
  requirePermission(PERMISSIONS.KDS_ACCESS),
  listTicketsHandler,
);
kdsRouter.get(
  "/config",
  authenticateKdsOrEmbed,
  requirePasswordChanged,
  requirePermission(PERMISSIONS.KDS_ACCESS),
  getKdsConfigHandler,
);
