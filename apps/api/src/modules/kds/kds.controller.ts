/** kds controller：校验入参、调 service、组织响应；无 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import {
  kdsConfigQuerySchema,
  kdsEmbedSessionExchangeSchema,
  kdsEmbedTicketRequestSchema,
  kdsTicketsQuerySchema,
} from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import { exchangeKdsEmbedTicket, issueKdsEmbedTicket } from "./kds-embed.service.js";
import { getKdsConfig, listTickets } from "./kds.service.js";

export async function listTicketsHandler(req: Request, res: Response): Promise<void> {
  const query = kdsTicketsQuerySchema.parse(req.query);
  success(res, await listTickets({ storeId: query.storeId, statuses: query.status }));
}

export async function getKdsConfigHandler(req: Request, res: Response): Promise<void> {
  const query = kdsConfigQuerySchema.parse(req.query);
  success(res, await getKdsConfig({ storeId: query.storeId }));
}

/** App 申请内嵌看板一次性换票（员工登录态，门店须在数据范围内） */
export async function issueKdsEmbedTicketHandler(req: Request, res: Response): Promise<void> {
  const input = kdsEmbedTicketRequestSchema.parse(req.body);
  success(res, await issueKdsEmbedTicket(input));
}

/** 公开兑换内嵌看板只读会话（一次性 ticket + 按 IP 限流） */
export async function exchangeKdsEmbedTicketHandler(req: Request, res: Response): Promise<void> {
  const input = kdsEmbedSessionExchangeSchema.parse(req.body);
  const clientIp = req.ip ?? req.socket.remoteAddress ?? "unknown";
  success(res, await exchangeKdsEmbedTicket(input, clientIp));
}
