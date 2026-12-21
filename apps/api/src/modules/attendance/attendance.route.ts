/**
 * attendance route：前缀 /api/v1/attendance。
 *
 * 本人视角四个接口（clock-in / clock-out / me/today / me/records）登录即可、不需要功能权限码：
 * 员工能不能打卡由「是否绑定门店 + 是否在职」决定，而不是由权限配置决定——
 * 若把打卡做成权限码，店长漏配一次就会让整店打不了卡。
 * 本人接口不跨人/跨店（查询一律用 getContext().userId，不接受客户端传 employeeId）。
 * 管理端接口（/manage/*）是另一套视角：读（看板 / 工时汇总）要 attendance:manage 或 attendance:read
 * （总部职能域跨店只读：管理端可以查看、查询）；写（补卡 / 复核）只认 attendance:manage（门店：店长 / 经理 / 厨师长，副厨师长继承）；
 * 门店数据范围见 attendance-manage.service.ts。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import {
  authenticate,
  requirePasswordChanged,
  requirePermission,
} from "../auth/auth.middleware.js";
import {
  clockInHandler,
  clockOutHandler,
  getManageBoardHandler,
  getManageSummaryHandler,
  getTodayHandler,
  listMyRecordsHandler,
  patchAttendanceHandler,
  reviewAttendanceHandler,
} from "./attendance.controller.js";

export const attendanceRouter: Router = Router();
attendanceRouter.use(authenticate, requirePasswordChanged);
attendanceRouter.post("/clock-in", clockInHandler);
attendanceRouter.post("/clock-out", clockOutHandler);
attendanceRouter.get("/me/today", getTodayHandler);
attendanceRouter.get("/me/records", listMyRecordsHandler);

// 读（看板、工时汇总）：attendance:manage（门店：店长 / 经理 / 厨师长，副厨师长继承）或 attendance:read（总部职能域：超管 / 财务，跨店只读）。
// 写（补卡、复核）：只认 attendance:manage —— 管理端不写入、不介入（2026-12-22 口径）。
// service 内再按门店数据范围（resolveStoreScope）收口：门店管理层只能看/管自己店，总部按数据范围跨店只读。
attendanceRouter.get(
  "/manage/board",
  requirePermission(PERMISSIONS.ATTENDANCE_MANAGE, PERMISSIONS.ATTENDANCE_READ),
  getManageBoardHandler,
);
attendanceRouter.get(
  "/manage/summary",
  requirePermission(PERMISSIONS.ATTENDANCE_MANAGE, PERMISSIONS.ATTENDANCE_READ),
  getManageSummaryHandler,
);
attendanceRouter.post(
  "/manage/patch",
  requirePermission(PERMISSIONS.ATTENDANCE_MANAGE),
  patchAttendanceHandler,
);
attendanceRouter.post(
  "/manage/review",
  requirePermission(PERMISSIONS.ATTENDANCE_MANAGE),
  reviewAttendanceHandler,
);
