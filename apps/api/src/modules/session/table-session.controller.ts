/** session controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { success } from "../../core/response/index.js";
import {
  createTableSessionSchema,
  listTableSessionsQuerySchema,
  mergeTableSessionSchema,
  qrOpenTableSessionSchema,
  updateTableSessionSchema,
} from "./table-session.schema.js";
import {
  closeTableSession,
  createTableSession,
  getTableSession,
  issueTableQrCode,
  listTableSessions,
  mergeTableSession,
  qrOpenTableSession,
  settleTableSession,
  updateTableSession,
} from "./table-session.service.js";

export async function listTableSessionsHandler(req: Request, res: Response): Promise<void> {
  success(res, await listTableSessions(listTableSessionsQuerySchema.parse(req.query)));
}

export async function getTableSessionHandler(req: Request, res: Response): Promise<void> {
  success(res, await getTableSession(String(req.params.id)));
}

export async function createTableSessionHandler(req: Request, res: Response): Promise<void> {
  success(res, await createTableSession(createTableSessionSchema.parse(req.body)), 201);
}

export async function updateTableSessionHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await updateTableSession(String(req.params.id), updateTableSessionSchema.parse(req.body)),
  );
}

export async function mergeTableSessionHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await mergeTableSession(String(req.params.id), mergeTableSessionSchema.parse(req.body)),
  );
}

export async function settleTableSessionHandler(req: Request, res: Response): Promise<void> {
  success(res, await settleTableSession(String(req.params.id)));
}

export async function closeTableSessionHandler(req: Request, res: Response): Promise<void> {
  success(res, await closeTableSession(String(req.params.id)));
}


/** 扫码开台：验签失败 403；已有占用会话直接返回（201 仍表示「进入会话成功」，created 字段区分） */
export async function qrOpenTableSessionHandler(req: Request, res: Response): Promise<void> {
  const input = qrOpenTableSessionSchema.parse(req.body);
  const result = await qrOpenTableSession(input);
  success(res, result, result.created ? 201 : 200);
}

/** 桌码发放（管理端桌台页）：按门店 + 桌台生成签名桌码 */
export async function issueTableQrCodeHandler(req: Request, res: Response): Promise<void> {
  success(res, await issueTableQrCode(String(req.params.storeId), String(req.params.tableId)));
}
