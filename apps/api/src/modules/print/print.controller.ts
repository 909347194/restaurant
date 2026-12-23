/** print controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { z } from "zod";
import { page, success } from "../../core/response/index.js";
import { pushPendingToStore } from "../../infra/socket/socket.gateway.js";
import {
  updatePrintContentSettingsSchema,
  updatePrintRoutingSchema,
  createPrintTaskSchema,
  createPrinterSchema,
  listPrintTasksQuerySchema,
  listPrintersQuerySchema,
  reprintTaskSchema,
  resolveTaskSchema,
  updatePrinterSchema,
} from "./print.schema.js";
import {
  createPrintTask,
  createPrinter,
  getPrintContentSettings,
  getTask,
  listPrintRouting,
  listPrinters,
  listTasks,
  markStaleSentAsUnknown,
  reprintTask,
  resolveTask,
  updatePrintContentSettings,
  updatePrintRouting,
  updatePrinter,
} from "./print.service.js";

// ---------- 打印设备 ----------

export async function listPrintersHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listPrinters(listPrintersQuerySchema.parse(req.query));
  page(res, list, total);
}

export async function createPrinterHandler(req: Request, res: Response): Promise<void> {
  success(res, await createPrinter(createPrinterSchema.parse(req.body)), 201);
}

export async function updatePrinterHandler(req: Request, res: Response): Promise<void> {
  success(res, await updatePrinter(updatePrinterSchema.parse({ ...req.body, id: req.params.id })));
}

// ---------- 打印任务 ----------

export async function listTasksHandler(req: Request, res: Response): Promise<void> {
  const { list, total } = await listTasks(listPrintTasksQuerySchema.parse(req.query));
  page(res, list, total);
}

export async function getTaskHandler(req: Request, res: Response): Promise<void> {
  success(res, await getTask(String(req.params.id)));
}

/** 管理端也可直接建单（如手工补一张单据）；正常业务由事件钩子调用 service。 */
export async function createTaskHandler(req: Request, res: Response): Promise<void> {
  const task = await createPrintTask(createPrintTaskSchema.parse(req.body));
  // 有在线客户端则实时下发，无则保持 PENDING 等重连补发
  await pushPendingToStore(task.storeId);
  success(res, task, 201);
}

/** 人工确认结果未知任务 */
export async function resolveTaskHandler(req: Request, res: Response): Promise<void> {
  success(res, await resolveTask(String(req.params.id), resolveTaskSchema.parse(req.body)));
}

/** 补打审批：生成新任务（新 task_no），有在线客户端则实时下发 */
export async function reprintTaskHandler(req: Request, res: Response): Promise<void> {
  const task = await reprintTask(String(req.params.id), reprintTaskSchema.parse(req.body ?? {}));
  await pushPendingToStore(task.storeId);
  success(res, task);
}

/** 手动触发超时扫描（定时任务入口；供运维/测试） */
export async function scanTimeoutHandler(_req: Request, res: Response): Promise<void> {
  const changed = await markStaleSentAsUnknown();
  success(res, { changedCount: changed.length, taskNos: changed });
}

// ---------- 打印内容（小票模板）配置 ----------

export async function getPrintContentSettingsHandler(req: Request, res: Response): Promise<void> {
  const storeId = z.string().uuid("门店 ID 须为 UUID").parse(req.query.storeId);
  success(res, await getPrintContentSettings(storeId));
}

export async function updatePrintContentSettingsHandler(
  req: Request,
  res: Response,
): Promise<void> {
  success(res, await updatePrintContentSettings(updatePrintContentSettingsSchema.parse(req.body)));
}

// ---------- 分厨路由规则 ----------

export async function getPrintRoutingHandler(req: Request, res: Response): Promise<void> {
  const storeId = z.string().uuid("门店 ID 须为 UUID").parse(req.query.storeId);
  success(res, await listPrintRouting(storeId));
}

export async function updatePrintRoutingHandler(req: Request, res: Response): Promise<void> {
  success(res, await updatePrintRouting(updatePrintRoutingSchema.parse(req.body)));
}
