/** chat controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { success } from "../../core/response/index.js";
import {
  listStoreChatMessagesQuerySchema,
  markStoreChatReadSchema,
  sendStoreChatMessageSchema,
  storeChatGroupQuerySchema,
} from "@restaurant/shared";
import {
  getStoreGroup,
  getStoreUnread,
  listStoreChatGroups,
  listStoreChatMessages,
  markStoreChatRead,
  sendStoreChatMessage,
} from "./chat.service.js";

export async function getStoreGroupHandler(req: Request, res: Response): Promise<void> {
  const query = storeChatGroupQuerySchema.parse(req.query);
  success(res, await getStoreGroup(query));
}

export async function listStoreChatGroupsHandler(_req: Request, res: Response): Promise<void> {
  success(res, await listStoreChatGroups());
}

export async function listStoreChatMessagesHandler(req: Request, res: Response): Promise<void> {
  const query = listStoreChatMessagesQuerySchema.parse(req.query);
  success(res, await listStoreChatMessages(query));
}

export async function sendStoreChatMessageHandler(req: Request, res: Response): Promise<void> {
  const input = sendStoreChatMessageSchema.parse(req.body);
  success(res, await sendStoreChatMessage(input), 201);
}

export async function getStoreUnreadHandler(_req: Request, res: Response): Promise<void> {
  success(res, await getStoreUnread());
}

export async function markStoreChatReadHandler(req: Request, res: Response): Promise<void> {
  const input = markStoreChatReadSchema.parse(req.body);
  success(res, await markStoreChatRead(input));
}
