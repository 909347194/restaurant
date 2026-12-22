/** guest-chat controller：Zod 入参校验、调 service、组织响应（图片读取直接返回二进制）。 */
import type { Request, Response } from "express";
import {
  guestChatMessagesQuerySchema,
  guestChatSendInputSchema,
  guestChatStaffMessagesQuerySchema,
  guestChatStaffReadInputSchema,
  guestChatStaffSendInputSchema,
} from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import {
  getGuestChatOverview,
  getGuestChatState,
  listGuestChatMessages,
  listGuestChatMessagesForStaff,
  markGuestChatRead,
  readGuestChatMediaForGuest,
  readGuestChatMediaForStaff,
  sendGuestChatMessage,
  sendGuestChatStaffMessage,
  uploadGuestChatMedia,
  uploadGuestChatStaffMedia,
} from "./guest-chat.service.js";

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

export async function getGuestChatStateHandler(_req: Request, res: Response): Promise<void> {
  success(res, await getGuestChatState());
}

export async function listGuestChatMessagesHandler(req: Request, res: Response): Promise<void> {
  const query = guestChatMessagesQuerySchema.parse(req.query);
  success(res, await listGuestChatMessages(query));
}

export async function sendGuestChatMessageHandler(req: Request, res: Response): Promise<void> {
  const input = guestChatSendInputSchema.parse(req.body);
  success(res, await sendGuestChatMessage(input), 201);
}

export async function uploadGuestChatMediaHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await uploadGuestChatMedia(req.body, req.headers["content-type"]),
    201,
  );
}

export async function readGuestChatMediaHandler(req: Request, res: Response): Promise<void> {
  const media = await readGuestChatMediaForGuest(String(req.params.id ?? ""));
  sendMediaBinary(res, media);
}

// ---- 员工端 ----

export async function getGuestChatOverviewHandler(_req: Request, res: Response): Promise<void> {
  success(res, await getGuestChatOverview());
}

export async function listGuestChatMessagesForStaffHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const query = guestChatStaffMessagesQuerySchema.parse(req.query);
  success(res, await listGuestChatMessagesForStaff(query));
}

export async function sendGuestChatStaffMessageHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const input = guestChatStaffSendInputSchema.parse(req.body);
  success(res, await sendGuestChatStaffMessage(input), 201);
}

export async function markGuestChatReadHandler(req: Request, res: Response): Promise<void> {
  const input = guestChatStaffReadInputSchema.parse(req.body);
  success(res, await markGuestChatRead(input));
}

export async function uploadGuestChatStaffMediaHandler(
  req: Request,
  res: Response,
): Promise<void> {
  success(
    res,
    await uploadGuestChatStaffMedia(req.body, req.headers["content-type"]),
    201,
  );
}

export async function readGuestChatStaffMediaHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const media = await readGuestChatMediaForStaff(String(req.params.id ?? ""));
  sendMediaBinary(res, media);
}