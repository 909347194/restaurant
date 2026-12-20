/** announcement controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { createAnnouncementSchema } from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import {
  listActiveAnnouncements,
  listAnnouncements,
  listAnnouncementsForManage,
  markAnnouncementRead,
  publishAnnouncement,
  revokeAnnouncement,
} from "./announcement.service.js";

export async function listActiveAnnouncementsHandler(_req: Request, res: Response): Promise<void> {
  success(res, await listActiveAnnouncements());
}

export async function listAnnouncementsHandler(_req: Request, res: Response): Promise<void> {
  success(res, await listAnnouncements());
}

export async function markAnnouncementReadHandler(req: Request, res: Response): Promise<void> {
  success(res, await markAnnouncementRead(String(req.params.id)));
}

export async function publishAnnouncementHandler(req: Request, res: Response): Promise<void> {
  const input = createAnnouncementSchema.parse(req.body);
  success(res, await publishAnnouncement(input), 201);
}

export async function revokeAnnouncementHandler(req: Request, res: Response): Promise<void> {
  success(res, await revokeAnnouncement(String(req.params.id)));
}

export async function listAnnouncementsForManageHandler(
  _req: Request,
  res: Response,
): Promise<void> {
  success(res, await listAnnouncementsForManage());
}
