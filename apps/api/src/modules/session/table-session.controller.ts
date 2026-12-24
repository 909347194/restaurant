/** session controller：校验入参、调 service、组织响应；不写 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { success } from "../../core/response/index.js";
import {
  createTableSessionSchema,
  listTableSessionsQuerySchema,
  mergeTableSessionSchema,
  qrOpenTableSessionSchema,
  setKitchenHoldSchema,
  setServedItemsSchema,
  updateTableSessionSchema,
} from "./table-session.schema.js";
import {
  closeTableSession,
  createTableSession,
  getTableSession,
  listTableSessions,
  mergeTableSession,
  reopenTableSession,
  setTableSessionItemsServed,
  setTableSessionKitchenHold,
  settleTableSession,
  updateTableSession,
} from "./table-session.service.js";
import { issueTableQr, openTableSessionByQr } from "./table-qr.service.js";
import { issueTableSessionEntryTicket } from "./table-session-entry-ticket.service.js";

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

/** 结账后加菜：SETTLED → OPEN（需重新收款、结账） */
export async function reopenTableSessionHandler(req: Request, res: Response): Promise<void> {
  success(res, await reopenTableSession(String(req.params.id)));
}

/** 签发桌码：返回签名与扫码路径，管理端桌台页渲染成二维码 */
export async function issueTableQrHandler(req: Request, res: Response): Promise<void> {
  success(res, await issueTableQr(String(req.params.storeId), String(req.params.tableId)));
}

/** 验签开台：created=false 表示同桌已有 OPEN 会话，直接进入（200）；真建会话返回 201 */
export async function openTableSessionByQrHandler(req: Request, res: Response): Promise<void> {
  const result = await openTableSessionByQr(qrOpenTableSessionSchema.parse(req.body));
  success(res, result, result.created ? 201 : 200);
}

/** 员工代客点单：签发一次性换票（App 点单 Tab「堂食点单」→ WebView 打开 /entry） */
export async function issueTableSessionEntryTicketHandler(
  req: Request,
  res: Response,
): Promise<void> {
  success(res, await issueTableSessionEntryTicket(String(req.params.id)));
}

/** 标记 / 撤销本桌菜品已上（App 桌台详情逐菜勾选、全部上齐、撤销） */
export async function setTableSessionItemsServedHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await setTableSessionItemsServed(
      String(req.params.id),
      setServedItemsSchema.parse(req.body),
    ),
  );
}

/** 整桌等叫 / 叫起：员工最终决定，订单级记录并实时通知 KDS */
export async function setTableSessionKitchenHoldHandler(
  req: Request,
  res: Response,
): Promise<void> {
  success(
    res,
    await setTableSessionKitchenHold(
      String(req.params.id),
      setKitchenHoldSchema.parse(req.body),
    ),
  );
}
