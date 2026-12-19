/** 桌台档案 controller：校验入参、调 service、组织响应。 */
import type { Request, Response } from "express";
import { success } from "../../core/response/index.js";
import {
  createDiningTableSchema,
  updateDiningTableSchema,
} from "@restaurant/shared";
import {
  createDiningTable,
  deleteDiningTable,
  listDiningTables,
  updateDiningTable,
} from "./dining-table.service.js";

export async function listDiningTablesHandler(req: Request, res: Response): Promise<void> {
  success(res, await listDiningTables(String(req.params.storeId)));
}

export async function createDiningTableHandler(req: Request, res: Response): Promise<void> {
  success(
    res,
    await createDiningTable(
      String(req.params.storeId),
      createDiningTableSchema.parse(req.body),
    ),
    201,
  );
}

export async function updateDiningTableHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateDiningTable(String(req.params.id), updateDiningTableSchema.parse(req.body)));
}

export async function deleteDiningTableHandler(req: Request, res: Response): Promise<void> {
  await deleteDiningTable(String(req.params.id));
  success(res, null);
}
