/** chat controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { success } from "../../core/response/index.js";
import {
  listStoreChatMessagesQuerySchema,
  sendStoreChatMessageSchema,
} from "@restaurant/shared";
import { getStoreGroup, listStoreChatMessages, sendStoreChatMessage } from "./chat.service.js";

export async function getStoreGroupHandler(_req: Request, res: Response): Promise<void> {
  success(res, await getStoreGroup());
}

export async function listStoreChatMessagesHandler(req: Request, res: Response): Promise<void> {
  const query = listStoreChatMessagesQuerySchema.parse(req.query);
  success(res, await listStoreChatMessages(query));
}

export async function sendStoreChatMessageHandler(req: Request, res: Response): Promise<void> {
  const input = sendStoreChatMessageSchema.parse(req.body);
  success(res, await sendStoreChatMessage(input), 201);
}
