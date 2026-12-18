/** 商品二期 controller：校验入参、调 service、组织响应；无 try-catch（全局错误中间件兜底）。 */
import type { Request, Response } from "express";
import { success } from "../../core/response/index.js";
import {
  createGoodsSkuSchema,
  createOptionGroupSchema,
  createOptionSchema,
  updateGoodsSkuSchema,
  updateOptionGroupSchema,
  updateOptionSchema,
} from "./goods-option.schema.js";
import {
  createGroup,
  createOption,
  createSku,
  deleteGroup,
  deleteOption,
  deleteSku,
  listGroups,
  listSkus,
  updateGroup,
  updateOption,
  updateSku,
} from "./goods-option.service.js";

// ---- 规格 SKU ----

export async function listSkusHandler(req: Request, res: Response): Promise<void> {
  success(res, await listSkus(String(req.params.goodsId)));
}

export async function createSkuHandler(req: Request, res: Response): Promise<void> {
  success(res, await createSku(String(req.params.goodsId), createGoodsSkuSchema.parse(req.body)), 201);
}

export async function updateSkuHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateSku(String(req.params.id), updateGoodsSkuSchema.parse(req.body)));
}

export async function deleteSkuHandler(req: Request, res: Response): Promise<void> {
  await deleteSku(String(req.params.id));
  success(res, null);
}

// ---- 选项组 ----

export async function listGroupsHandler(req: Request, res: Response): Promise<void> {
  success(res, await listGroups(String(req.params.goodsId)));
}

export async function createGroupHandler(req: Request, res: Response): Promise<void> {
  success(res, await createGroup(String(req.params.goodsId), createOptionGroupSchema.parse(req.body)), 201);
}

export async function updateGroupHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateGroup(String(req.params.id), updateOptionGroupSchema.parse(req.body)));
}

export async function deleteGroupHandler(req: Request, res: Response): Promise<void> {
  await deleteGroup(String(req.params.id));
  success(res, null);
}

// ---- 选项 ----

export async function createOptionHandler(req: Request, res: Response): Promise<void> {
  success(res, await createOption(String(req.params.groupId), createOptionSchema.parse(req.body)), 201);
}

export async function updateOptionHandler(req: Request, res: Response): Promise<void> {
  success(res, await updateOption(String(req.params.id), updateOptionSchema.parse(req.body)));
}

export async function deleteOptionHandler(req: Request, res: Response): Promise<void> {
  await deleteOption(String(req.params.id));
  success(res, null);
}
