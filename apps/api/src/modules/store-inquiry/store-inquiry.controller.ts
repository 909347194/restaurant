/** store-inquiry controller：门店咨询顾客端与员工端接口的入参校验与响应组织。 */
import type { Request, Response } from "express";
import { z } from "zod";
import {
  GUEST_CHAT_PAGE_SIZE_DEFAULT,
  GUEST_CHAT_PAGE_SIZE_MAX,
  guestChatMessagesQuerySchema,
  guestChatSendInputSchema,
  storeInquiryCreateThreadSchema,
} from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import { optionalMemberIdFromAuthorization } from "../consumer/consumer.auth.js";
import {
  createStoreInquiryThread,
  getStoreInquiryState,
  listStoreInquiryMessages,
  listStoreInquiryMessagesForStaff,
  markStoreInquiryRead,
  readStoreInquiryMediaForGuest,
  readStoreInquiryMediaForStaff,
  sendStoreInquiryMessage,
  sendStoreInquiryStaffMessage,
  uploadStoreInquiryMedia,
  uploadStoreInquiryStaffMedia,
} from "./store-inquiry.service.js";

const staffInquiryMessagesQuerySchema = z.object({
  threadId: z.string().uuid("咨询线程 ID 须为 UUID"),
  beforeSeq: z.coerce.number().int().positive().optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(GUEST_CHAT_PAGE_SIZE_MAX)
    .default(GUEST_CHAT_PAGE_SIZE_DEFAULT),
});

const staffInquiryReadSchema = z.object({
  threadId: z.string().uuid("咨询线程 ID 须为 UUID"),
});

const staffInquirySendSchema = guestChatSendInputSchema.and(
  z.object({
    threadId: z.string().uuid("咨询线程 ID 须为 UUID"),
    replyToMessageId: z.string().uuid("引用消息 ID 须为 UUID").optional(),
  }),
);

function sendMediaBinary(res: Response, media: { buffer: Buffer; mime: string }): void {
  res.status(200);
  res.setHeader("Content-Type", media.mime);
  res.setHeader("Content-Length", String(media.buffer.length));
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", "inline");
  res.end(media.buffer);
}

// ---- 顾客端 ----

export async function createStoreInquiryThreadHandler(req: Request, res: Response): Promise<void> {
  const input = storeInquiryCreateThreadSchema.parse(req.body);
  const memberId = optionalMemberIdFromAuthorization(req.headers.authorization);
  success(res, await createStoreInquiryThread({ ...input, memberId }), 201);
}

export async function getStoreInquiryStateHandler(_req: Request, res: Response): Promise<void> {
  success(res, await getStoreInquiryState());
}

export async function listStoreInquiryMessagesHandler(req: Request, res: Response): Promise<void> {
  const query = guestChatMessagesQuerySchema.parse(req.query);
  success(res, await listStoreInquiryMessages(query));
}

export async function sendStoreInquiryMessageHandler(req: Request, res: Response): Promise<void> {
  const input = guestChatSendInputSchema.parse(req.body);
  success(res, await sendStoreInquiryMessage(input), 201);
}

export async function uploadStoreInquiryMediaHandler(req: Request, res: Response): Promise<void> {
  success(res, await uploadStoreInquiryMedia(req, req.headers["content-type"]), 201);
}

export async function readStoreInquiryMediaHandler(req: Request, res: Response): Promise<void> {
  const media = await readStoreInquiryMediaForGuest(String(req.params.id ?? ""));
  sendMediaBinary(res, media);
}

// ---- 员工端 ----

export async function listStoreInquiryMessagesForStaffHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const query = staffInquiryMessagesQuerySchema.parse(req.query);
  success(res, await listStoreInquiryMessagesForStaff(query));
}

export async function sendStoreInquiryStaffMessageHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const input = staffInquirySendSchema.parse(req.body);
  success(res, await sendStoreInquiryStaffMessage(input), 201);
}

export async function markStoreInquiryReadHandler(req: Request, res: Response): Promise<void> {
  const input = staffInquiryReadSchema.parse(req.body);
  success(res, await markStoreInquiryRead(input.threadId));
}

export async function uploadStoreInquiryStaffMediaHandler(
  req: Request,
  res: Response,
): Promise<void> {
  success(res, await uploadStoreInquiryStaffMedia(req, req.headers["content-type"]), 201);
}

export async function readStoreInquiryStaffMediaHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const media = await readStoreInquiryMediaForStaff(String(req.params.id ?? ""));
  sendMediaBinary(res, media);
}