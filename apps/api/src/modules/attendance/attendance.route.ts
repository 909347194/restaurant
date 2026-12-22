/**
 * attendance route：前缀 /api/v1/attendance。
 *
 * 本人视角四个接口（clock-in / clock-out / me/today / me/records）登录即可、不需要功能权限码：
 * 员工能不能打卡由「是否绑定门店 + 是否在职」决定，而不是由权限配置决定——
 * 若把打卡做成权限码，店长漏配一次就会让整店打不了卡。
 * 本人接口不跨人/跨店（查询一律用 getContext().userId，不接受客户端传 employeeId）。
 * 管理视角接口（/manage/*，相对 /me/* 本人视角）：读（看板 / 工时汇总）只认 attendance:read，
 * 写（补卡 / 复核）只认 attendance:manage——两枚码都归门店管理层（店长 / 经理 / 厨师长，副厨师长继承），语义正交。
 * 2026-12-22 口径：考勤由门店管理；管理端（只读「考勤查询」页）按职能负责，当前总部尚无考勤职能角色（未来「总部-人事」），
 * 落地后被授予 attendance:read 即可只读查询。门店数据范围见 attendance-manage.service.ts。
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

// 读（看板、工时汇总）：只认 attendance:read —— 门店管理层持有（App 工作台「考勤管理」看板 / 工时汇总）；
// 管理端按职能负责考勤，当前总部尚无该职能角色，落地后授予 attendance:read 即可只读查询（按数据范围收口）。
// 写（补卡、复核）：只认 attendance:manage —— 只归门店（店长 / 经理 / 厨师长，副厨师长继承）；管理端不写入、不介入。
// service 内再按门店数据范围（resolveStoreScope）收口：门店管理层只能看/管自己店，总部职能按数据范围收口。
attendanceRouter.get(
  "/manage/board",
  requirePermission(PERMISSIONS.ATTENDANCE_READ),
  getManageBoardHandler,
);
attendanceRouter.get(
  "/manage/summary",
  requirePermission(PERMISSIONS.ATTENDANCE_READ),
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
