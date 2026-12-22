/** chat controller：校验入参、调 service、组织响应。 */
import { access } from "node:fs/promises";
import type { Request, Response } from "express";
import { z } from "zod";
import { ERROR_CODES } from "@restaurant/shared";
import { BusinessError } from "../../core/errors/business.error.js";
import { success } from "../../core/response/index.js";
import {
  listStoreChatMessagesQuerySchema,
  markStoreChatReadSchema,
  sendStoreChatImageSchema,
  sendStoreChatMessageSchema,
  storeChatGroupQuerySchema,
  uploadStoreChatImageBinaryQuerySchema,
} from "@restaurant/shared";
import {
  getStoreGroup,
  getStoreUnread,
  listStoreChatGroups,
  listStoreChatMessages,
  markStoreChatRead,
  sendStoreChatImage,
  sendStoreChatImageBinary,
  sendStoreChatMessage,
  uploadStoreChatImageOriginal,
} from "./chat.service.js";
import {
  chatMediaContentType,
  chatMediaFilePathIfValid,
  verifyChatMediaSignature,
} from "./chat.media.js";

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

function contentTypeOf(req: Request): string {
  return (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

/** 二进制流式上传压缩图：Content-Type 必须 image/jpeg，元数据走 query */
export async function sendStoreChatImageBinaryHandler(
  req: Request,
  res: Response,
): Promise<void> {
  if (contentTypeOf(req) !== "image/jpeg") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "仅支持 JPEG 图片，请重新拍照后发送", 400);
  }
  const query = uploadStoreChatImageBinaryQuerySchema.parse(req.query);
  success(res, await sendStoreChatImageBinary(query, req), 201);
}

const ORIGINAL_CONTENT_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/** 补传图片原图：请求体为原始二进制流（JPEG/PNG/WebP），边读边落盘，不再整包 express.raw */
export async function uploadStoreChatImageOriginalHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const { messageId } = uploadOriginalParamsSchema.parse(req.params);
  if (!ORIGINAL_CONTENT_TYPES.has(contentTypeOf(req))) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "仅支持 JPEG/PNG/WebP 原图，请重新拍照后发送",
      400,
    );
  }
  success(res, await uploadStoreChatImageOriginal(messageId, req));
}

/**
 * 群聊图片私有访问：/uploads/chat/:fileName?exp=&sig=（HMAC 短时签名）。
 * 不再挂公开静态目录；签名缺失/过期/篡改/文件名非法一律 403，文件不存在 404。
 */
export async function serveChatMediaHandler(req: Request, res: Response): Promise<void> {
  const rawFileName = req.params.fileName;
  const fileName = Array.isArray(rawFileName) ? (rawFileName[0] ?? "") : (rawFileName ?? "");
  if (!verifyChatMediaSignature(fileName, req.query.exp, req.query.sig)) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "图片链接无效或已过期", 403);
  }
  const filePath = chatMediaFilePathIfValid(fileName);
  if (!filePath) throw new BusinessError(ERROR_CODES.FORBIDDEN, "图片链接无效或已过期", 403);
  try {
    await access(filePath);
  } catch {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "图片不存在或已过期", 404);
  }
  res.setHeader("Content-Type", chatMediaContentType(fileName));
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("Content-Disposition", "inline");
  res.sendFile(filePath);
}

export async function getStoreUnreadHandler(_req: Request, res: Response): Promise<void> {
  success(res, await getStoreUnread());
}

export async function markStoreChatReadHandler(req: Request, res: Response): Promise<void> {
  const input = markStoreChatReadSchema.parse(req.body);
  success(res, await markStoreChatRead(input));
}
