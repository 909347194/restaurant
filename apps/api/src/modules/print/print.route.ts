/**
 * print route：独立前缀 /api/v1/print；全部挂在 authenticate + requirePasswordChanged 之后。
 * 打印管理是店外管理端能力，静态门槛 PAGE_ACCESS.printManagement（超管 + 店长），
 * 数据范围仍由 service 的 resolveStoreScope + assertStoreInScope 二次校验。
 */
import { Router } from "express";
import { PERMISSIONS } from "@restaurant/shared";
import {
  authenticate,
  requirePasswordChanged,
  requirePermission,
} from "../auth/auth.middleware.js";
import {
  createPrinterHandler,
  createTaskHandler,
  getPrintContentSettingsHandler,
  getPrintRoutingHandler,
  getTaskHandler,
  listPrintersHandler,
  listTasksHandler,
  reprintTaskHandler,
  resolveTaskHandler,
  scanTimeoutHandler,
  updatePrintContentSettingsHandler,
  updatePrintRoutingHandler,
  updatePrinterHandler,
} from "./print.controller.js";

export const printRouter: Router = Router();
printRouter.use(authenticate, requirePasswordChanged, requirePermission(PERMISSIONS.PRINT_MANAGE));

// 打印设备配置
printRouter.get("/printers", listPrintersHandler);
printRouter.post("/printers", createPrinterHandler);
printRouter.patch("/printers/:id", updatePrinterHandler);

// 打印内容（小票模板）配置：门店级抬头/页脚/份数
printRouter.get("/settings", getPrintContentSettingsHandler);
printRouter.put("/settings", updatePrintContentSettingsHandler);

// 分厨路由：分类 / 单品 → 后厨档口打印机
printRouter.get("/routing", getPrintRoutingHandler);
printRouter.put("/routing", updatePrintRoutingHandler);

// 打印任务
printRouter.get("/tasks", listTasksHandler);
printRouter.post("/tasks", createTaskHandler);
// 超时扫描（SENT 无回执 → UNKNOWN）必须在 /tasks/:id 之前注册，避免被路径参数吞掉
printRouter.post("/tasks/scan-timeout", scanTimeoutHandler);
printRouter.get("/tasks/:id", getTaskHandler);
// 异常确认 / 补打：仅结果未知/失败任务可操作，service 校验状态
printRouter.post("/tasks/:id/resolve", resolveTaskHandler);
printRouter.post("/tasks/:id/reprint", reprintTaskHandler);
