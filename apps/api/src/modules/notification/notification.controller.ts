/** notification controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { registerDeviceTokenSchema, unregisterDeviceTokenSchema } from "@restaurant/shared";
import { success } from "../../core/response/index.js";
import {
  getMyUnreadCount,
  listMyNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  registerDeviceToken,
  unregisterDeviceToken,
} from "./notification.service.js";

export async function listMyNotificationsHandler(_req: Request, res: Response): Promise<void> {
  success(res, await listMyNotifications());
}

export async function getMyUnreadCountHandler(_req: Request, res: Response): Promise<void> {
  success(res, await getMyUnreadCount());
}

export async function markNotificationReadHandler(req: Request, res: Response): Promise<void> {
  success(res, await markNotificationRead(String(req.params.id)));
}

export async function markAllNotificationsReadHandler(_req: Request, res: Response): Promise<void> {
  success(res, await markAllNotificationsRead());
}

export async function registerDeviceTokenHandler(req: Request, res: Response): Promise<void> {
  const input = registerDeviceTokenSchema.parse(req.body);
  success(res, await registerDeviceToken(input));
}

export async function unregisterDeviceTokenHandler(req: Request, res: Response): Promise<void> {
  const input = unregisterDeviceTokenSchema.parse(req.body);
  success(res, await unregisterDeviceToken(input.token));
}
