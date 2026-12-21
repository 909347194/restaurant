/** attendance controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { success } from "../../core/response/index.js";
import {
  attendanceManageQuerySchema,
  attendancePatchSchema,
  attendancePunchSchema,
  attendanceRecordsQuerySchema,
  attendanceReviewSchema,
} from "@restaurant/shared";
import { clockIn, clockOut, getToday, listMyRecords } from "./attendance.service.js";
import {
  getAttendanceBoard,
  getAttendanceSummary,
  patchAttendance,
  reviewAttendance,
} from "./attendance-manage.service.js";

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

/* ------------------------------ 管理端（超管 / 门店管理层） ------------------------------ */

export async function getManageBoardHandler(req: Request, res: Response): Promise<void> {
  const query = attendanceManageQuerySchema.parse(req.query);
  success(res, await getAttendanceBoard(query));
}

export async function getManageSummaryHandler(req: Request, res: Response): Promise<void> {
  const query = attendanceManageQuerySchema.parse(req.query);
  success(res, await getAttendanceSummary(query));
}

export async function patchAttendanceHandler(req: Request, res: Response): Promise<void> {
  const input = attendancePatchSchema.parse(req.body);
  success(res, await patchAttendance(input), 201);
}

export async function reviewAttendanceHandler(req: Request, res: Response): Promise<void> {
  const input = attendanceReviewSchema.parse(req.body);
  success(res, await reviewAttendance(input));
}
