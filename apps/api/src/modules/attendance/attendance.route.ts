/**
 * attendance route：前缀 /api/v1/attendance。
 *
 * 四个接口都是「本人视角」，登录即可、不需要功能权限码：
 * 员工能不能打卡由「是否绑定门店 + 是否在职」决定，而不是由权限配置决定——
 * 若把打卡做成权限码，店长漏配一次就会让整店打不了卡。
 * 跨人/跨店的读取不存在（查询一律用 getContext().userId，不接受客户端传 employeeId）。
 */
import { Router } from "express";
import { authenticate, requirePasswordChanged } from "../auth/auth.middleware.js";
import {
  clockInHandler,
  clockOutHandler,
  getTodayHandler,
  listMyRecordsHandler,
} from "./attendance.controller.js";

export const attendanceRouter: Router = Router();
attendanceRouter.use(authenticate, requirePasswordChanged);
attendanceRouter.post("/clock-in", clockInHandler);
attendanceRouter.post("/clock-out", clockOutHandler);
attendanceRouter.get("/me/today", getTodayHandler);
attendanceRouter.get("/me/records", listMyRecordsHandler);
