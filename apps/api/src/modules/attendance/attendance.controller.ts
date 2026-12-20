/** attendance controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { success } from "../../core/response/index.js";
import { attendancePunchSchema, attendanceRecordsQuerySchema } from "@restaurant/shared";
import { clockIn, clockOut, getToday, listMyRecords } from "./attendance.service.js";

export async function clockInHandler(req: Request, res: Response): Promise<void> {
  const punch = attendancePunchSchema.parse(req.body);
  success(res, await clockIn(punch), 201);
}

export async function clockOutHandler(req: Request, res: Response): Promise<void> {
  const punch = attendancePunchSchema.parse(req.body);
  success(res, await clockOut(punch));
}

export async function getTodayHandler(_req: Request, res: Response): Promise<void> {
  success(res, await getToday());
}

export async function listMyRecordsHandler(req: Request, res: Response): Promise<void> {
  const query = attendanceRecordsQuerySchema.parse(req.query);
  success(res, await listMyRecords(query));
}
