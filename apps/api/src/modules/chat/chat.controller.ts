/** chat controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { z } from "zod";
import { success } from "../../core/response/index.js";
import {
  listStoreChatMessagesQuerySchema,
  markStoreChatReadSchema,
  sendStoreChatImageSchema,
  sendStoreChatMessageSchema,
  storeChatGroupQuerySchema,
} from "@restaurant/shared";
import {
  getStoreGroup,
  getStoreUnread,
  listStoreChatGroups,
  listStoreChatMessages,
  markStoreChatRead,
  sendStoreChatImage,
  sendStoreChatMessage,
  uploadStoreChatImageOriginal,
} from "./chat.service.js";

const uploadOriginalParamsSchema = z.object({
  messageId: z.string().uuid("消息 ID 须为 UUID"),
});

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

export async function sendStoreChatImageHandler(req: Request, res: Response): Promise<void> {
  const input = sendStoreChatImageSchema.parse(req.body);
  success(res, await sendStoreChatImage(input), 201);
}

/** 补传图片原图：请求体为原始二进制（image/jpeg | image/png | image/webp），已由 express.raw 解析为 Buffer */
export async function uploadStoreChatImageOriginalHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const { messageId } = uploadOriginalParamsSchema.parse(req.params);
  success(res, await uploadStoreChatImageOriginal(messageId, req.body));
}

export async function getStoreUnreadHandler(_req: Request, res: Response): Promise<void> {
  success(res, await getStoreUnread());
}

export async function markStoreChatReadHandler(req: Request, res: Response): Promise<void> {
  const input = markStoreChatReadSchema.parse(req.body);
  success(res, await markStoreChatRead(input));
}
